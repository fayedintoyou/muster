import { describe, expect, it } from 'vitest';
import {
  ASK_GAP_MS,
  type AnnouncedNight,
  type BoardEntry,
  type EntryInput,
  announceMessage,
  announceable,
  askMessage,
  board,
  boardDays,
  boardTitle,
  boardOpenId,
  boardSync,
  dayHeading,
  entryFrom,
  entryLine,
  entryValue,
  eventPanel,
  featuredNight,
  regulars,
  fingerprint,
  inDiscordWindow,
  jumpUrl,
  movedCard,
  needsText,
  nextDigest,
  nextRefresh,
  panelId,
  parseAnnounceOpenId,
  parseBoardOpenId,
  parseBoardSelectId,
  parseEntryValue,
  parsePanelId,
  roleMentions,
  standing,
  stillNeeds,
  weekEnd,
  weekOf,
  weeklyDigest,
} from './discordBoard';
import { altAsk, joinSpecAsk, lateAsk, noteModal, onboardAsk, parseCustomId, specAsk } from './card';
import { LATE_STEPS } from './signup';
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
    expect(entryLine(entryFrom(input(signups)), CHI, true)).toBe(`<t:${at(17, 20) / 1000}:t> (7–10pm server) **Barrow Deeps** · 3/10`);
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
    entry({ night: '2026-12-20', start: at(20, 12), end: at(20, 15), name: 'Last day in view' }),
    entry({ night: '2026-12-20', start: at(20, 23) + 60_000, end: at(21, 2), name: 'Too far' }),
    entry({ night: '2026-12-12', start: at(12, 20), end: at(12, 23), name: 'Ended' }),
  ];

  it('groups a week ahead by the guild’s days, today first, dropping ended and later nights', () => {
    const days = boardDays(entries, NY, NOW);
    expect(days.map((d) => d.date)).toEqual(['2026-12-13', '2026-12-14', '2026-12-17', '2026-12-20']);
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
    expect(embed.fields.map((f) => f.name)).toEqual(['today · Sun Dec 13', 'tomorrow · Mon Dec 14', 'Thu Dec 17', 'Sun Dec 20']);
    const rows = msg.components as Row[];
    expect(rows).toHaveLength(2);
    const select = rows[0].components[0];
    expect(parseBoardSelectId(select.custom_id!)).toEqual({ channel: '123456789012', page: 0 });
    // Called-off nights are on the board but not in the menu.
    expect(select.options!.map((o) => o.label)).toEqual(['today · Sunday clears', 'Thu Dec 17 · Barrow Deeps', 'Sun Dec 20 · Last day in view']);
    expect(select.options![1].description).toBe('7–10pm server · needs 1 tank, 2 healers, 4 dps');
    expect(parseEntryValue(select.options![1].value)).toEqual({ poll: 'abcdefgh', owner: 'raid', night: '2026-12-17' });
    expect(rows[1].components[2]).toEqual({ type: 2, style: 5, label: 'Open website (optional)', url: 'https://muster.fayelore.com/e/abcdefgh' });
    expect(rows[1].components[1]).toMatchObject({ label: 'Getting started', custom_id: 'raider-help' });
    expect(rows[1].components[0]).toMatchObject({ style: 2, label: 'Raider menu', custom_id: 'raider' });
  });

  it('says so when nothing is planned', () => {
    const msg = board({ channel: '123456789012', tz: NY, realm: '', url: 'https://x', entries: [], now: NOW });
    expect((msg.embeds![0] as { description: string }).description).toContain('Nothing planned in the next seven days.');
    expect(msg.components).toHaveLength(1);
  });

  it('stays inside Discord’s limits with a crowded week', () => {
    const many: BoardEntry[] = [];
    for (let d = 13; d <= 19; d++) {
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
    expect(embed.description).toMatch(/\n\n\d+ more on muster\.$/);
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
    expect(nextRefresh(entries, NY, NOW, true)).toBe(at(13, 20));
    expect(nextRefresh(entries, NY, NOW)).toBe(at(13, 23));
    expect(nextRefresh([], NY, NOW)).toBe(at(14, 0));
    // A night not yet shown is come back for at the exact instant it is a week ahead, before anything else.
    const later = entry({ night: '2026-12-20', start: at(20, 13), end: at(20, 15) });
    expect(nextRefresh([later], NY, NOW)).toBe(at(13, 13));
    expect(boardDays([later], NY, at(13, 13) - 1)).toEqual([]);
    expect(boardDays([later], NY, at(13, 13)).map((d) => d.date)).toEqual(['2026-12-20']);
  });
});

it('keeps complete names and counts omitted people when a single role fills the directory', () => {
  const members = Array.from({ length: 150 }, (_, i) => person('raider' + String(i).padStart(26, '0'), 'warlock', [], ['dps']));
  const team = { id: 'team', name: 'Ember', size: 0, closed: false, makeup: {}, raid: null, members: members.map(p => p.id) };
  const text = regulars([team], [team], members);
  expect(text.length).toBeLessThanOrEqual(2000);
  const shown = members.filter(p => text.includes(p.name)).length;
  expect(shown).toBeGreaterThan(30);
  expect(text).toContain(`…and ${150 - shown} more on muster`);
});

describe('the private panel', () => {
  const base = { poll, people, team: null, raid: { start: 'w4/1200', minutes: 180 }, url: 'https://x', detail: ['Bring fire resistance'] };

  it.each(['Mrrgle', 'Grrgle'])('uses just %s for a named subgroup signup', name => {
    const linked = [{ id: 'sub', parent: 'main', name: 'Murky ' + name }, { id: 'main', name: 'Murky' }];
    const entry = { ...entryFrom(input(signups)), name: 'Murky ' + name + ' (Group) - Barrows Deep' };
    const card = featuredNight({ ...base, entry, event: signups }, 'Murky & Murky ' + name, NOW, linked);
    expect(card.embeds?.[0]).toMatchObject({ title: name });
    const panel = eventPanel({ ...base, entry, event: signups, viewer: 'tank1', officer: false }, NOW, linked);
    expect(panel.embeds?.[0]).toMatchObject({ title: name });
    const single = eventPanel({ ...base, entry, event: signups, viewer: 'tank1', officer: false }, NOW, [linked[0]], [linked[1]]);
    expect(single.embeds?.[0]).toMatchObject({ title: name });
    expect(entry.name).toContain('Barrows Deep');
  });

  it('shows live status and compact role rows without repeating the team or class', () => {
    const entry = { ...entryFrom(input(signups)), name: 'Murky Monday' };
    const show = (team: string, now: number) => featuredNight({ ...base, entry, event: signups }, team, now);
    const live = show('Murky', entry.start);
    expect(live.embeds?.[0]).toMatchObject({ title: 'Murky Monday', color: 0x74dbc7, fields: [] });
    expect(JSON.stringify(live)).toMatch(/In progress.*Tanks.*tank1/);
    expect(JSON.stringify(live)).not.toMatch(/warrior|emoji/);
    const local = `<t:${entry.start / 1000}:f> – <t:${entry.end / 1000}:t>`;
    expect(JSON.stringify(live)).toContain(`${local} · 7–10pm server time`);
    const noRealm = featuredNight({ ...base, poll: { ...poll, realm: '' }, entry, event: signups }, 'Murky', entry.start);
    expect(JSON.stringify(noRealm)).toContain(`${local} · 🟢`);
    expect(JSON.stringify(noRealm)).not.toContain('server time');
    expect((live.components as Row[])[0].components.map(c => c.style)).toEqual([3, 2, 2, 2, 2]);
    const future = show('Terky', entry.start - 1);
    expect(future.embeds?.[0]).toMatchObject({ color: 0xffbf6a });
    expect(JSON.stringify(future)).not.toContain('In progress');
  });

  it('features only seated names, with no notes, answers or private update controls', () => {
    const msg = featuredNight({ ...base, entry: entryFrom(input(signups)), event: signups }, 'Murky', NOW);
    expect(msg.embeds?.[0]).toMatchObject({ url: base.url });
    expect(msg.flags).toBeUndefined();
    expect(msg.allowed_mentions).toEqual({ parse: [] });
    const text = JSON.stringify(msg);
    expect(text).toContain('tank1');
    expect(text).toContain('30m late');
    expect(text).not.toMatch(/hard stop|family thing|Your answer|dps2|Bring fire|Roster as of|Private copy|updates automatically/);
    // Who is out is named on the card itself, once, and not counted again in the footer.
    expect(msg.embeds?.[0]).toMatchObject({ description: expect.stringContaining('**❌ Out 1**　🏹 dps3'), footer: { text: 'Maybe 1' } });
    expect(text.match(/Out 1/g)).toHaveLength(1);
    const rows = msg.components as Row[];
    expect(rows).toHaveLength(1);
    expect(rows[0].components.map(c => c.label)).toEqual(['In', 'Late', 'Maybe', 'Out', 'Details']);
    expect(rows[0].components.every(c => c.custom_id?.startsWith('f:'))).toBe(true);
    const draft = entryFrom(input(signups, { curation: { published: false } }));
    expect(JSON.stringify(featuredNight({ ...base, entry: draft, event: signups }, 'Murky', NOW))).not.toMatch(/tank1|heal1|dps1/);
  });

  it.each([false, true])('names who is out on a curated card, published: %s', published => {
    const card = featuredNight({ ...base, entry: entryFrom(input(signups, { curation: { published } })), event: signups }, 'Murky', NOW);
    const embed = card.embeds![0] as { fields: { name: string; value: string }[]; footer?: { text: string } };
    expect(embed.fields.filter(f => f.name.includes('Out'))).toEqual([{ name: '❌ Out 1', value: '🏹 dps3' }]);
    expect(embed.footer?.text ?? '').not.toContain('Out');
    expect(JSON.stringify(card)).not.toContain('family thing');
  });

  it('leaves Out off the card when nobody who may sign up is out', () => {
    const none: EventSignups = { people: { tank1: signups.people.tank1 }, moves: {} };
    // An old "out" from someone no longer allowed on a team-only raid is not named either.
    const stale: EventSignups = { people: { ...none.people, dps3: signups.people.dps3 }, moves: {} };
    const team = { members: ['tank1'], size: 10, makeup: {}, closed: true };
    for (const [event, seats] of [[none, null], [stale, team]] as const) {
      const card = featuredNight({ ...base, team: seats, entry: entryFrom(input(event)), event }, 'Murky', NOW);
      expect(JSON.stringify(card)).not.toMatch(/Out \d|❌|dps3/);
    }
  });

  it('counts everyone out on a card too crowded to name them all', () => {
    const crowd = Array.from({ length: 400 }, (_, i) => person(`absent${String(i).padStart(3, '0')}`, 'mage', ['frost'], ['dps']));
    const event: EventSignups = { people: Object.fromEntries(crowd.map((p, i) => [p.id, { status: 'out' as const, at: i, note: 'secret' }])), moves: {} };
    const card = featuredNight({ ...base, people: crowd, entry: entryFrom({ ...input(event), people: crowd }), event }, 'Murky', NOW);
    const embed = card.embeds![0] as { fields: { name: string; value: string }[] };
    const out = embed.fields.find(f => f.name === '❌ Out 400')!;
    expect(out.value.length).toBeLessThanOrEqual(1024);
    const shown = out.value.match(/absent\d{3}/g)!.length;
    expect(out.value).toContain(`…and ${400 - shown} more on muster`);
    expect(JSON.stringify(card)).not.toContain('secret');
  });

  it('keeps the existing sign-up actions, privately, on panel ids', () => {
    const e = entryFrom(input(signups));
    const msg = eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: false }, NOW, [{ id: 'team', name: 'Murky' }]);
    expect(msg.embeds?.[0]).toMatchObject({
      title: 'Murky · Barrow Deeps',
      description: expect.stringContaining(`Private copy · Roster as of <t:${NOW / 1000}:R>`),
    });
    const text = JSON.stringify(msg);
    expect(text).toContain('same raid. Your signup counts once.');
    expect(text).toContain('public post updates automatically and keeps its original date');
    expect(text).toContain('This copy doesn’t update on its own. Tap **Refresh roster**');
    const guest = eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: false,
      team: { members: [], size: 10, makeup: {}, closed: true } }, NOW);
    expect(JSON.stringify(guest)).not.toContain('Your signup counts once');
    expect(JSON.stringify(guest)).toContain('Tap **Refresh**');
    expect((guest.components as Row[])[0].components.map(c => c.label)).toEqual(['Request a spot', 'Refresh', 'View on Muster']);
    // Only one team may be up next, but the joint event has the same title in both places.
    const linked = [{ id: 'one', name: 'Ash' }, { id: 'two', name: 'Beech' }];
    const joint = { ...base, entry: e, event: signups };
    const publicPost = featuredNight(joint, 'Beech', NOW, linked);
    const privateView = eventPanel({ ...joint, viewer: 'tank1', officer: false }, NOW, linked);
    for (const view of [publicPost, privateView]) expect(view.embeds?.[0]).toMatchObject({ title: 'Ash & Beech · Barrow Deeps' });
    expect(msg.flags).toBe(64);
    expect(msg.allowed_mentions).toEqual({ parse: [] });
    const rows = msg.components as Row[];
    const labels = rows.flatMap((r) => r.components.map((c) => c.label));
    expect(labels).toEqual(['in', 'late', 'maybe', 'out', 'Refresh roster', 'role / spec', 'on my alt', 'add note', 'Raider menu', 'View on Muster']);
    expect(rows[0].components[0].style).toBe(3);
    const presses = rows.flatMap((r) => r.components).filter((c) => c.custom_id?.startsWith('b:')).map((c) => parsePanelId(c.custom_id!)?.press);
    expect(presses).toEqual(['in', 'late', 'tentative', 'out', 'refresh', 'spec', 'alt', 'note']);
    // Panel ids never collide with the old cards' ids, so both work during the switch-over.
    expect(parseCustomId(panelId('abcdefgh', 'raid', '2026-12-17', 'in'))).toBeNull();
    expect(parsePanelId('m:abcdefgh:raid:2026-12-17:in')).toBeNull();
  });

  it('shows names to members but out notes only to officers and their owner', () => {
    const e = entryFrom(input(signups));
    const member = JSON.stringify(eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: false }));
    expect(member).toContain('tank1 · warrior');
    expect(member).toContain('heal1 · priest (30m late)');
    // Icons as on the cards: the guild's own emoji for a class or role when it has one, a plain one otherwise.
    const iconed = JSON.stringify(eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: false, emojis: { warrior: { id: '1', name: 'muster_warrior' }, tank: { id: '2', name: 'muster_tank' } } }));
    expect(iconed).toContain('<:muster_warrior:1> tank1 · warrior');
    expect(iconed).toContain('<:muster_tank:2> Tanks');
    expect(member).toContain('✨ heal1 · priest');
    // Someone late reads that they're late, not a plain "in".
    expect(JSON.stringify(eventPanel({ ...base, entry: e, event: signups, viewer: 'heal1', officer: false }))).toContain('You’re coming 30m late, with a seat.');
    expect(member).not.toContain('hard stop 11');
    expect(member).not.toContain('family thing');
    // Who is out is named for everyone; why stays with the officers.
    expect(member).toContain('❌ Out 1');
    expect(member).toContain('dps3 · ');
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
    expect(labels).toEqual(['available', 'late', 'maybe', 'can’t', 'Refresh roster']);
    const officer = JSON.stringify(eventPanel({ ...base, entry: draft, event: curated, viewer: 'dps1', officer: true }));
    expect(officer).toContain('Picked so far (only officers see this) 1/10');
    expect(officer).toContain('Available, not picked 2');
    // A curated night names who can't come too, for members and officers.
    expect(memberJson).toContain('❌ Out 1');
    expect(memberJson).toContain('dps3 · ');
    expect(memberJson).not.toContain('family thing');
    expect(officer).toContain('❌ Out 1');
    const posted = entryFrom(input(curated, { curation: { published: true } }));
    expect(JSON.stringify(eventPanel({ ...base, entry: posted, event: curated, viewer: 'dps1', officer: false }))).toContain('dps3 · ');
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
    expect(JSON.stringify(msg)).not.toContain('Roster as of');
    expect((msg.components as Row[]).flatMap((r) => r.components).map((c) => c.label)).toEqual(['Raider menu']);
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
      message: {
        content: '<@&555555555555>\n1 night this week, still looking for people: https://discord.com/channels/1/2/3',
        allowed_mentions: { roles: ['555555555555'] },
      },
      week: '2026-12-14',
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


// Faults found by running the builders with crowded and hostile inputs.

type PanelEmbed = { title: string; description: string; fields: { name: string; value: string }[] };
const embedSize = (e: PanelEmbed) => e.title.length + e.description.length + e.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);

describe('the panel counts what it cuts', () => {
  // A 40-seat raid with 120 sign-ups, every one with a 100-character note, seen by an officer.
  const crowd = Array.from({ length: 140 }, (_, i) =>
    person(i === 0 ? '…and ok' : `r${String(i).padStart(3, '0')}`, 'mage', ['frost'], [i < 8 ? 'tank' : i < 30 ? 'healer' : 'dps']),
  );
  const status = (i: number) => (i < 90 ? 'in' : i < 105 ? 'tentative' : i < 120 ? 'late' : 'out') as 'in' | 'tentative' | 'late' | 'out';
  const event: EventSignups = {
    people: Object.fromEntries(crowd.map((p, i) => [p.id, { status: status(i), at: i, late: 15, note: 'n'.repeat(100) }])),
    moves: {},
  };
  const big = { ...input(event), people: crowd, poll: { ...poll, size: 40, makeup: { tank: 4, healer: 10 } } };
  const panel = (over: { officer: boolean; detail?: string[] }) =>
    eventPanel({ poll: big.poll, people: crowd, team: null, raid: { start: 'w4/1200', minutes: 180 }, url: 'https://x', entry: entryFrom(big), event, viewer: crowd[1].id, ...over });

  for (const officer of [true, false]) {
    it(`shows lines plus “N more” equal to the true total in every field (${officer ? 'officer' : 'member'})`, () => {
      // Event notes at their 200-character limit push the whole embed over 6000, so fields are cut twice over.
      const msg = panel({ officer, detail: ['d', 'e', 'f', 'g'].map((c) => c.repeat(200)) });
      const embed = msg.embeds![0] as PanelEmbed;
      expect(embedSize(embed)).toBeLessThanOrEqual(6000);
      let cut = 0;
      for (const f of embed.fields) {
        expect(f.value.length).toBeLessThanOrEqual(1024);
        const total = f.name.match(/(?:Tanks|Healers|DPS|Standby|Maybe|Out) (\d+)/);
        if (!total) continue;
        const lines = f.value.split('\n');
        const more = lines.at(-1)!.match(/^…and (\d+) more on muster$/);
        const shown = more ? lines.length - 1 : lines.length;
        if (more) cut++;
        expect(shown + (more ? Number(more[1]) : 0), f.name).toBe(Number(total[1]));
      }
      // With notes in view the embed is over its limit, so something really was cut.
      if (officer) expect(cut).toBeGreaterThan(0);
    });
  }

  it('counts the newline before “N more”, so a field lands on its limit and not one over', () => {
    // Found by review: ten sign-ups whose lines came to exactly one character more than a field holds.
    for (let pad = 80; pad <= 95; pad++) {
      const ten = Array.from({ length: 10 }, (_, i) => ({ ...person(`q${i}`, 'mage', ['frost'], ['dps']), name: `Raider000${i}` }));
      const ev: EventSignups = { people: Object.fromEntries(ten.map((p, i) => [p.id, { status: 'in' as const, at: i, note: 'n'.repeat(i < 8 ? pad + 4 : pad) }])), moves: {} };
      const e = { ...input(ev), people: ten, poll: { ...poll, size: 40, makeup: { tank: 4, healer: 10 } } };
      const msg = eventPanel({ poll: e.poll, people: ten, team: null, raid: { start: 'w4/1200', minutes: 180 }, url: 'https://x', entry: entryFrom(e), event: ev, viewer: 'q0', officer: true });
      for (const f of (msg.embeds![0] as PanelEmbed).fields) expect(f.value.length, `${f.name} at ${pad}`).toBeLessThanOrEqual(1024);
    }
    for (let d = 1790; d <= 1830; d++) {
      const embed = panel({ officer: true, detail: ['d'.repeat(d)] }).embeds![0] as PanelEmbed;
      expect(embedSize(embed), `detail ${d}`).toBeLessThanOrEqual(6000);
    }
  });

  it('keeps a name that starts like the count line when its field is cut', () => {
    // Thirty dps with long notes: the field is cut, and its first line is a name that looks like the count.
    const thirty = Array.from({ length: 30 }, (_, i) => ({ ...person(`d${i}`, 'mage', ['frost'], ['dps']), name: i === 0 ? '…and ok' : `Dps${i}` }));
    const ev: EventSignups = { people: Object.fromEntries(thirty.map((p, i) => [p.id, { status: 'in' as const, at: i, note: 'n'.repeat(100) }])), moves: {} };
    const e = { ...input(ev), people: thirty, poll: { ...poll, size: 40, makeup: { tank: 4, healer: 10 } } };
    const msg = eventPanel({ poll: e.poll, people: thirty, team: null, raid: { start: 'w4/1200', minutes: 180 }, url: 'https://x', entry: entryFrom(e), event: ev, viewer: 'd1', officer: true });
    const dps = (msg.embeds![0] as PanelEmbed).fields.find((f) => f.name.includes('DPS'))!;
    const lines = dps.value.split('\n');
    expect(lines.at(-1)).toMatch(/^…and \d+ more on muster$/);
    expect(lines[0]).toMatch(/^\S+ …and ok/);
    expect(lines.length - 1 + Number(lines.at(-1)!.match(/\d+/)![0])).toBe(Number(dps.name.match(/DPS (\d+)/)![1]));
  });

  it('keeps a long title and long event notes inside Discord’s limits', () => {
    const long = { ...entryFrom(big), name: 'T'.repeat(300) };
    const msg = eventPanel({ poll: big.poll, people: crowd, team: null, raid: { start: 'w4/1200', minutes: 180 }, url: 'https://x', entry: long, event, viewer: crowd[1].id, officer: true, detail: ['d'.repeat(3000)] });
    const embed = msg.embeds![0] as PanelEmbed;
    expect(embed.title.length).toBeLessThanOrEqual(256);
    expect(embed.description.length).toBeLessThanOrEqual(2000);
    const b = board({ channel: '123456789012', tz: NY, realm: CHI, url: 'https://x', entries: [], now: NOW, title: 'B'.repeat(300) });
    expect((b.embeds![0] as { title: string }).title.length).toBeLessThanOrEqual(256);
  });

  it('refuses ids naming a date that isn’t one, and never cuts a label through an emoji', () => {
    expect(parseEntryValue('abcdefgh:raid:2026-13-45')).toBeNull();
    expect(parseEntryValue('abcdefgh:raid:2026-02-30')).toBeNull();
    expect(parsePanelId('b:abcdefgh:raid:2026-13-45:in')).toBeNull();
    const e = { ...entryFrom(big), name: '🔥'.repeat(60) };
    const two = board({ channel: '123456789012', tz: NY, realm: CHI, url: 'https://x', entries: [e, { ...e, owner: 'other1' }], now: NOW });
    const label = (two.components![0] as { components: { options: { label: string }[] }[] }).components[0].options[0].label;
    expect(label.length).toBeLessThanOrEqual(100);
    expect(label.isWellFormed()).toBe(true);
    // An odd character earlier in a title that isn’t cut is left alone, emoji after it and all.
    const odd = board({ channel: '123456789012', tz: NY, realm: CHI, url: 'https://x', entries: [], now: NOW, title: '\uD800🔥' });
    expect((odd.embeds![0] as { title: string }).title.endsWith('🔥')).toBe(true);
  });

  it('keeps a name that starts like the count line, and lets no name or note make a mention', () => {
    const hostile = [person('x1', 'mage', ['frost'], ['dps']), person('x2', 'mage', ['frost'], ['dps'])];
    hostile[0].name = '…and 9 more on muster';
    hostile[1].name = '@everyone <@&123456789012> **b**';
    const ev: EventSignups = { people: { x1: { status: 'in', at: 1, note: '<@123456789012> hi @here' }, x2: { status: 'in', at: 2 } }, moves: {} };
    const e = { ...input(ev), people: hostile };
    const msg = eventPanel({ poll, people: hostile, team: null, raid: { start: 'w4/1200', minutes: 180 }, url: 'https://x', entry: entryFrom(e), event: ev, viewer: 'x1', officer: true });
    const json = JSON.stringify(msg);
    expect(json).toContain('…and 9 more on muster · mage');
    expect(json).not.toMatch(/<@|@everyone|@here/);
    expect(msg.allowed_mentions).toEqual({ parse: [] });
  });
});

describe('the weekly heads-up', () => {
  const open = [entry({ night: '2026-12-17' })];
  const base = { channel: '123456789012', entries: open, tz: NY, boardUrl: 'https://discord.com/channels/1/2/3' };
  const ids = (n: number) => Array.from({ length: n }, (_, i) => String(900000000000000000n + BigInt(i)));
  const mentioned = (content: string) => [...content.matchAll(/<@&(\d+)>/g)].map((m) => m[1]);

  it('keeps its text and link and lists exactly the roles it wrote, whatever the role count', () => {
    const roles = ids(100);
    const sent = weeklyDigest({ ...base, roles, now: at(14, 9) })!;
    const content = sent.message.content!;
    expect(content.length).toBeLessThanOrEqual(2000);
    expect(content.endsWith('https://discord.com/channels/1/2/3')).toBe(true);
    const written = mentioned(content);
    expect(written.length).toBeGreaterThan(0);
    expect(written.length).toBeLessThan(100);
    expect(written).toEqual(roles.slice(0, written.length));
    expect(sent.message.allowed_mentions).toEqual({ roles: written });
  });

  it('writes no role twice or one that is not an id, and nothing when none is left', () => {
    const sent = weeklyDigest({ ...base, roles: ['900000000000000001', '900000000000000001', '1234>@everyone', 'x'], now: at(14, 9) })!;
    expect(sent.message.allowed_mentions).toEqual({ roles: ['900000000000000001'] });
    expect(weeklyDigest({ ...base, roles: ['1234>@everyone'], now: at(14, 9) })).toBeNull();
  });

  it('only goes out on a Monday from 09:00 in the guild’s zone, once a week', () => {
    const roles = ['900000000000000001'];
    expect(weeklyDigest({ ...base, roles, now: at(14, 0) })).toBeNull();
    expect(weeklyDigest({ ...base, roles, now: at(14, 8) + 59 * 60_000 })).toBeNull();
    expect(weeklyDigest({ ...base, roles, now: at(14, 9) })?.week).toBe('2026-12-14');
    expect(weeklyDigest({ ...base, roles, now: at(14, 23) })?.week).toBe('2026-12-14');
    // The same moment is 08:00 in Chicago, so a Chicago guild waits an hour.
    expect(weeklyDigest({ ...base, tz: CHI, roles, now: at(14, 9) })).toBeNull();
    expect(weeklyDigest({ ...base, tz: CHI, roles, now: at(14, 10) })?.week).toBe('2026-12-14');
    // Not on any other day, even if nothing was ever announced: switching a board on mid-week says nothing.
    for (const day of [15, 16, 17, 18, 19, 20]) expect(weeklyDigest({ ...base, roles, now: at(day, 12) })).toBeNull();
    expect(weeklyDigest({ ...base, roles, now: at(14, 9), lastWeek: weekOf(NY, at(14, 9)) })).toBeNull();
    expect(weeklyDigest({ ...base, roles, now: at(21, 9), lastWeek: '2026-12-14', entries: [entry({ night: '2026-12-22', start: at(22, 20), end: at(22, 23) })] })?.week).toBe('2026-12-21');
  });
});

describe('a channel with one night to open', () => {
  const channel = '123456789012';
  const mk = (entries: BoardEntry[]) => board({ channel, tz: NY, realm: CHI, url: 'https://x', entries, now: NOW });
  const types = (msg: ReturnType<typeof board>) => (msg.components as Row[]).flatMap((r) => r.components.map((c) => c.type));

  it('gets a button that names the night, not a menu with one option', () => {
    const msg = mk([entry({}), entry({ night: '2026-12-14', start: at(14, 21), end: at(14, 23), name: 'Pug night', owner: 'pug001', state: 'off' })]);
    const row = (msg.components as Row[])[0];
    expect(types(msg)).toEqual([2, 2, 2, 2]);
    expect(row.components[0]).toMatchObject({ style: 1, label: 'sign up or see who’s coming' });
    const id = row.components[0].custom_id!;
    expect(id.length).toBeLessThanOrEqual(100);
    expect(parseBoardOpenId(id)).toEqual({ channel, poll: 'abcdefgh', owner: 'raid', night: '2026-12-17' });
    expect(id).toBe(boardOpenId(channel, { poll: 'abcdefgh', owner: 'raid', night: '2026-12-17' }));
    // The menu's own ids and the button's never read as each other.
    expect(parseBoardSelectId(id)).toBeNull();
    expect(parseBoardOpenId(`bs:${channel}:0`)).toBeNull();
    expect(parseBoardOpenId('bs:123456789012:abcdefgh:raid:2026-13-45x')).toBeNull();
  });

  it('keeps the menu for two nights, and offers nothing to open when all are called off', () => {
    expect(types(mk([entry({}), entry({ night: '2026-12-18', start: at(18, 20), end: at(18, 23), owner: 'team1' })]))).toEqual([3, 2, 2, 2]);
    expect(types(mk([entry({ state: 'off' })]))).toEqual([2, 2, 2]);
  });
});

describe('the menu’s placeholder with several pages', () => {
  it('dates a night already under way past midnight as today, like its option', () => {
    const now = at(13, 1);
    const entries = [entry({ night: '2026-12-12', start: at(12, 23), end: at(13, 2), name: 'Late run' })];
    for (let i = 0; i < 29; i++) entries.push(entry({ night: `2026-12-${14 + (i % 6)}`, owner: `ev${String(i).padStart(4, '0')}`, start: at(14 + (i % 6), 10 + (i % 10)), end: at(14 + (i % 6), 12 + (i % 10)) }));
    const msg = board({ channel: '123456789012', tz: NY, realm: CHI, url: 'https://x', entries, now });
    const first = (msg.components as Row[])[0].components[0] as unknown as { placeholder: string; options: { label: string }[] };
    expect(first.options[0].label).toBe('today · Late run');
    expect(first.placeholder).toMatch(/^sign up or see who’s coming · Sun Dec 13–/);
  });
});

describe('panel ids', () => {
  it('reject a late step that is not one of the real ones', () => {
    for (const m of LATE_STEPS) expect(parsePanelId(`b:abcdefgh:raid:2026-12-17:late${m}`)?.press).toBe(`late${m}`);
    for (const bad of ['late99', 'late5', 'late00', 'late10']) expect(parsePanelId(`b:abcdefgh:raid:2026-12-17:${bad}`)).toBeNull();
    expect(parsePanelId('b:abcdefgh:raid:2026-12-17:late')?.press).toBe('late');
  });
});

describe('the asks, with the board’s prefix', () => {
  // A modal's text input has a plain id of its own ('note'); only the ids that carry a night count.
  const ids = (msg: unknown) => (JSON.stringify(msg).match(/"custom_id":"[^"]+"/g)!.map((s) => s.slice(13, -1))).filter((id) => id.includes(':'));
  const night = ['abcdefgh', 'raid', '2026-12-17'] as const;
  const alts = [{ id: 'ab12', name: 'Alty', cls: 'priest', specs: ['holy'], roles: ['healer'], updated: 0 }] as unknown as Parameters<typeof altAsk>[4];

  const cases: [string, (prefix?: 'm' | 'b') => unknown, string[]][] = [
    ['specAsk', (p) => specAsk(...night, 'mage', undefined, undefined, p), ['spec0', 'spec1', 'spec2', 'usual']],
    ['altAsk', (p) => altAsk(...night, 'Faye', alts, undefined, p), ['altab12', 'main']],
    ['lateAsk', (p) => lateAsk(...night, p), LATE_STEPS.map((m) => `late${m}`)],
    ['noteModal', (p) => noteModal(...night, 'x', p), ['note']],
  ];
  for (const [name, build, presses] of cases) {
    it(`${name} gives b: ids that the panel reads, and m: ids that the cards read`, () => {
      const b = ids(build('b'));
      expect(b.map((id) => parsePanelId(id)?.press)).toEqual(presses);
      expect(b.every((id) => id.startsWith('b:abcdefgh:raid:2026-12-17:') && id.length <= 100)).toBe(true);
      // Left out, it is what it always was: the same ids as asking for 'm'.
      expect(JSON.stringify(build())).toBe(JSON.stringify(build('m')));
      const m = ids(build());
      expect(m.map((id) => parseCustomId(id)?.press)).toEqual(presses);
      expect(m.map((id) => parsePanelId(id))).toEqual(m.map(() => null));
    });
  }
});

describe('the asks mention no one', () => {
  const night = ['abcdefgh', 'raid', '2026-12-17'] as const;
  const alts = [{ id: 'ab12', name: 'Alty', cls: 'priest', specs: ['holy'], roles: ['healer'], updated: 0 }] as unknown as Parameters<typeof altAsk>[4];
  const onboard = { poll: night[0], owner: night[1], night: night[2], intent: 'in' as const, url: 'https://x', claimable: [], classes: ['mage'] };
  it('says so on each, for the board’s panel and for the cards alike', () => {
    for (const prefix of ['m', 'b'] as const) {
      const asks = [
        lateAsk(...night, prefix),
        specAsk(...night, 'mage', undefined, undefined, prefix),
        altAsk(...night, 'Faye', alts, undefined, prefix),
        onboardAsk({ ...onboard, prefix }),
        joinSpecAsk({ ...onboard, cls: 'mage', prefix }),
      ];
      for (const ask of asks) expect(ask.allowed_mentions).toEqual({ parse: [] });
    }
  });
});

describe('the board’s title', () => {
  const teams = [
    { id: 'ember', name: 'Ember Hall' },
    { id: 'barrow', name: 'Barrow Deeps' },
  ];
  const base = { main: 'M', teams, pollTitle: 'Lamplight' };
  it('names the poll in the connected channel', () => {
    expect(boardTitle({ ...base, channel: 'M', overrides: { ember: 'E' } })).toBe('Lamplight · schedule');
  });
  it('names the team in its own channel', () => {
    expect(boardTitle({ ...base, channel: 'E', overrides: { ember: 'E' } })).toBe('Ember Hall · schedule');
  });
  it('names the poll when a team’s override is the connected channel, or two teams share one', () => {
    expect(boardTitle({ ...base, channel: 'M', overrides: { ember: 'M' } })).toBe('Lamplight · schedule');
    expect(boardTitle({ ...base, channel: 'E', overrides: { ember: 'E', barrow: 'E' } })).toBe('Lamplight · schedule');
  });
  it('is the title the board shows, cleaned of markup like any other', () => {
    const msg = board({ channel: 'E', tz: NY, realm: CHI, title: boardTitle({ ...base, channel: 'E', overrides: { ember: 'E' }, teams: [{ id: 'ember', name: '*Ember* Hall' }] }), url: 'https://x', entries: [], now: NOW });
    expect((msg.embeds![0] as { title: string }).title).toBe('Ember Hall · schedule');
  });
});

describe('the old card once its channel has a board', () => {
  const url = 'https://muster.example/e/abcdefgh?raid=raid&night=2026-12-17';
  const msg = movedCard({ title: 'Barrow Deeps · Thursday, Dec 17', board: jumpUrl('1', '2', '3'), url });
  it('is one line with a link to the board, and clears the card’s ping text', () => {
    expect(msg.content).toBe('');
    const [embed] = msg.embeds as { description: string; title?: string; fields?: unknown }[];
    expect(embed.description).toBe('**Barrow Deeps · Thursday, Dec 17** · signing up has moved to the [schedule](https://discord.com/channels/1/2/3).');
    expect(embed.description).not.toContain('\n');
    expect(embed.title).toBeUndefined();
    expect(embed.fields).toBeUndefined();
  });
  it('keeps only the Raider menu, no sign-up buttons, and mentions nobody', () => {
    const buttons = (msg.components as { components: { custom_id?: string; url?: string; style: number }[] }[]).flatMap((r) => r.components);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({ style: 2, custom_id: 'raider' });
    expect(buttons.some((b) => b.url)).toBe(false);
    expect(msg.allowed_mentions).toEqual({ parse: [] });
  });
});

describe('the officer’s ask for people', () => {
  const base = { poll, people, team: null, raid: { start: 'w4/1200', minutes: 180 }, url: 'https://x' };
  const e = entryFrom(input(signups));
  const rowsOf = (msg: { components?: object[] }) => msg.components as Row[];
  const labelsOf = (msg: { components?: object[] }) => rowsOf(msg).flatMap((r) => r.components.map((c) => c.label));

  it('has an id the panel reads, within Discord’s length', () => {
    const id = panelId('abcdefgh', 'k3m9xq4a', '2026-12-17', 'ask');
    expect(id).toBe('b:abcdefgh:k3m9xq4a:2026-12-17:ask');
    expect(id.length).toBeLessThanOrEqual(100);
    expect(parsePanelId(id)).toEqual({ poll: 'abcdefgh', owner: 'k3m9xq4a', night: '2026-12-17', press: 'ask' });
    for (const bad of ['b:abcdefgh:raid:2026-12-17:ASK', 'b:abcdefgh:raid:2026-12-17:ask:b', 'b:abcdefgh:raid:2026-12-17:asks', 'b:abcdefgh:raid:2026-12-17:']) expect(parsePanelId(bad), bad).toBeNull();
    // A card's ids never carry it.
    expect(parseCustomId('m:abcdefgh:raid:2026-12-17:ask')).toBeNull();
  });

  it('is on an officer’s panel only when asked for, and never on a member’s', () => {
    expect(labelsOf(eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: true, ask: true }))).toContain('ask for people');
    expect(labelsOf(eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: true }))).not.toContain('ask for people');
    expect(labelsOf(eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: true, ask: false }))).not.toContain('ask for people');
    // The caller can't hand it to a member: it is the panel that checks.
    expect(labelsOf(eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: false, ask: true }))).not.toContain('ask for people');
    const msg = eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: true, ask: true });
    const ask = rowsOf(msg).flatMap((r) => r.components).find((c) => c.label === 'ask for people')!;
    expect(parsePanelId(ask.custom_id!)?.press).toBe('ask');
    expect(rowsOf(msg).length).toBeLessThanOrEqual(5);
    // Called-off, there is nothing to ask for.
    const off = entryFrom(input(signups, { night: { night: '2026-12-17', start: at(17, 20), end: at(17, 23), off: true } }));
    expect(labelsOf(eventPanel({ ...base, entry: off, event: signups, viewer: 'tank1', officer: true, ask: true }))).toEqual(['Raider menu']);
  });

  it('knows what a night still needs, and that a full, sizeless or curated night needs nothing', () => {
    expect(stillNeeds(entry({}))).toBe('1 tank, 2 healers, 4 dps');
    expect(stillNeeds(entry({ filled: { tank: 2, healer: 3, dps: 4 }, seated: 9 }))).toBe('1 dps');
    expect(stillNeeds(entry({ filled: { tank: 2, healer: 3, dps: 5 }, seated: 10 }))).toBeNull();
    expect(stillNeeds(entry({ size: 0, want: {}, filled: {} }))).toBeNull();
    expect(stillNeeds(entry({ selection: 'curated' }))).toBeNull();
    expect(stillNeeds(entry({ state: 'off' }))).toBeNull();
  });

  it('mentions the raid’s roles and no one else, with what is needed and the board', () => {
    const roles = ['900000000000000001', '900000000000000002'];
    const msg = askMessage({ roles, title: 'Barrow Deeps · Thursday', needs: '1 healer, 2 dps', boardUrl: 'https://discord.com/channels/1/2/3' })!;
    expect(msg.content).toBe('<@&900000000000000001> <@&900000000000000002>\n**Barrow Deeps · Thursday** still needs 1 healer, 2 dps: https://discord.com/channels/1/2/3');
    expect(msg.allowed_mentions).toEqual({ roles });
    // Nothing that could name everyone or a person gets through, however it is written.
    const hostile = askMessage({ roles: ['everyone', '@everyone', '<@123456789012>', '900000000000000001'], title: '@everyone <@123456789012>', needs: '1 dps', boardUrl: 'https://x' })!;
    expect(hostile.allowed_mentions).toEqual({ roles: ['900000000000000001'] });
    expect(hostile.content).not.toMatch(/@everyone|<@1/);
    expect(askMessage({ roles: [], title: 'x', needs: '1 dps', boardUrl: 'https://x' })).toBeNull();
    expect(askMessage({ roles: ['nope'], title: 'x', needs: '1 dps', boardUrl: 'https://x' })).toBeNull();
    const many = askMessage({ roles: Array.from({ length: 100 }, (_, i) => String(900000000000000000n + BigInt(i))), title: 'x', needs: '1 dps', boardUrl: 'https://x' })!;
    expect(many.content!.length).toBeLessThanOrEqual(2000);
    expect(many.content!.endsWith('still needs 1 dps: https://x')).toBe(true);
  });

  it('can be used once in six hours', () => {
    expect(ASK_GAP_MS).toBe(6 * 3_600_000);
  });
});

describe('role mentions', () => {
  it('writes only ids that fit, once each', () => {
    expect(roleMentions(['900000000000000001', '900000000000000001', 'x'], 100)).toEqual({ roles: ['900000000000000001'], text: '<@&900000000000000001>' });
    expect(roleMentions(['900000000000000001'], 5)).toEqual({ roles: [], text: '' });
  });
});

describe('when the heads-up is next due', () => {
  it('is the coming Monday 09:00 in the guild’s zone, and the one after once this one has gone', () => {
    expect(nextDigest(NY, NOW)).toBe(at(14, 9));
    expect(nextDigest(NY, at(14, 8) + 59 * 60_000)).toBe(at(14, 9));
    expect(nextDigest(NY, at(14, 9))).toBe(at(21, 9));
    expect(nextDigest(NY, at(18, 12))).toBe(at(21, 9));
    // 09:00 in Chicago is an hour after 09:00 in New York.
    expect(nextDigest(CHI, at(14, 9))).toBe(at(14, 10));
  });
  it('is 09:00 by the clock on both sides of a change to summer time', () => {
    // Summer time began on Sunday 14 March 2027 in New York: Monday 8 March is 09:00 at UTC−5, Monday 15 March at UTC−4.
    const sat = zonedInstant({ y: 2027, m: 3, d: 13 }, 12 * 60, NY);
    const mon8 = zonedInstant({ y: 2027, m: 3, d: 8 }, 9 * 60, NY);
    const mon15 = zonedInstant({ y: 2027, m: 3, d: 15 }, 9 * 60, NY);
    expect(mon15 - mon8).toBe(7 * 86_400_000 - 3_600_000);
    expect(nextDigest(NY, sat)).toBe(mon15);
    expect(nextDigest(NY, mon8)).toBe(mon15);
    expect(new Date(mon15).toISOString()).toBe('2027-03-15T13:00:00.000Z');
    expect(new Date(nextDigest(NY, mon8 - 1)).toISOString()).toBe('2027-03-08T14:00:00.000Z');
    // And back, when it ends on Sunday 7 November 2027.
    const mon1 = zonedInstant({ y: 2027, m: 11, d: 1 }, 9 * 60, NY);
    const mon8n = zonedInstant({ y: 2027, m: 11, d: 8 }, 9 * 60, NY);
    expect(mon8n - mon1).toBe(7 * 86_400_000 + 3_600_000);
    expect(nextDigest(NY, mon1)).toBe(mon8n);
    // A zone with no summer time keeps its hour all year.
    const dubai = (d: number) => zonedInstant({ y: 2027, m: 3, d }, 9 * 60, 'Asia/Dubai');
    expect(nextDigest('Asia/Dubai', dubai(8))).toBe(dubai(15));
  });
  it('wakes the alarm at a moment that is itself a Monday morning in the guild’s zone', () => {
    for (const tz of [NY, CHI, 'Europe/London', 'Australia/Sydney', 'Pacific/Auckland']) {
      for (let day = 0; day < 400; day += 13) {
        const from = NOW + day * 86_400_000;
        const due = nextDigest(tz, from);
        expect(due).toBeGreaterThan(from);
        expect(due - from).toBeLessThanOrEqual(7 * 86_400_000 + 3_600_000);
        // The digest accepts exactly that moment, for a board never announced.
        expect(weeklyDigest({ channel: '123456789012', roles: ['900000000000000001'], entries: [entry({ start: due + 3_600_000, end: due + 7_200_000 })], tz, now: due, boardUrl: 'https://x' })).not.toBeNull();
        expect(weeklyDigest({ channel: '123456789012', roles: ['900000000000000001'], entries: [entry({ start: due + 3_600_000, end: due + 7_200_000 })], tz, now: due - 1, boardUrl: 'https://x' })).toBeNull();
      }
    }
  });
  it('ends the week at Monday 00:00 in the guild’s zone', () => {
    expect(weekEnd(NY, at(14, 9))).toBe(at(21, 0));
    expect(weekEnd(NY, at(20, 23))).toBe(at(21, 0));
    expect(weekEnd(NY, at(13, 12))).toBe(at(14, 0));
  });
});

describe('which nights Discord shows', () => {
  it('is those from seven times 24 hours before the start until the end', () => {
    const night = entry({ start: at(20, 20), end: at(20, 23) });
    expect(inDiscordWindow(night, at(13, 20) - 1)).toBe(false);
    expect(inDiscordWindow(night, at(13, 20))).toBe(true);
    expect(inDiscordWindow(night, at(20, 23) - 1)).toBe(true);
    expect(inDiscordWindow(night, at(20, 23))).toBe(false);
  });
});

describe('an officer’s announcement', () => {
  const ROLE = '900000000000000009';
  const night = (i: number, name = `Raid ${i} ${'x'.repeat(80)}`.slice(0, 80)): AnnouncedNight => ({
    poll: 'abcd1234',
    owner: i === 0 ? 'raid' : `team${i}`,
    night: `2026-12-${String(14 + i).padStart(2, '0')}`,
    name,
    start: at(14 + i, 20),
    end: at(14 + i, 22),
  });
  const input = { words: '@everyone @here <@&900000000000000001> <@1> hello', ping: ROLE, tz: NY, realm: CHI, url: 'https://muster.test/e/abcd1234', now: NOW };

  it('keeps eight long-named nights inside Discord’s limits, with the date written out and only the one role mentioned', () => {
    const message = announceMessage({ ...input, nights: Array.from({ length: 8 }, (_, i) => night(i)) })!;
    expect(message.content).toBe(`<@&${ROLE}>\n${input.words}`);
    expect(message.allowed_mentions).toEqual({ roles: [ROLE] });
    const rows = message.components as { components: { label: string; custom_id?: string }[] }[];
    expect(rows.length).toBeLessThanOrEqual(5);
    for (const row of rows) expect(row.components.length).toBeLessThanOrEqual(5);
    const buttons = rows.flatMap((r) => r.components).filter((b) => b.custom_id);
    expect(buttons).toHaveLength(8);
    for (const b of buttons) {
      expect(b.label.length).toBeLessThanOrEqual(80);
      expect(b.custom_id!.length).toBeLessThanOrEqual(100);
      expect(b.label).not.toMatch(/today|tomorrow/i);
      expect(parseAnnounceOpenId(b.custom_id!)).toMatchObject({ poll: 'abcd1234' });
    }
    expect(buttons[0].label).toMatch(/^Mon Dec 14 · /);
    const embed = (message.embeds as { description: string }[])[0];
    expect(embed.description.split('\n')).toHaveLength(8);
    expect(embed.description.length).toBeLessThan(4096);
    expect(JSON.stringify(message).length).toBeLessThan(6000);
  });

  it('leaves out a night called off or over, and says nothing with nothing left', () => {
    const nights = [night(0, 'Kept'), { ...night(1, 'Called off'), off: true }, { ...night(2, 'Over'), end: NOW - 1 }];
    const message = announceMessage({ ...input, words: '', ping: 'none', nights })!;
    expect(message.content).toBeUndefined();
    expect(message.allowed_mentions).toEqual({ parse: [] });
    expect((message.embeds as { description: string }[])[0].description).toMatch(/^\*\*Kept\*\* · <t:\d+:F> · /);
    expect(JSON.stringify(message)).not.toMatch(/Called off|Over/);
    expect(announceMessage({ ...input, words: '', nights: nights.slice(1) })).toBeNull();
    // The words alone, as an officer’s message before there were nights: no embed, no buttons.
    expect(announceMessage({ ...input, nights: nights.slice(1) })).toEqual({ content: `<@&${ROLE}>\n${input.words}`, allowed_mentions: { roles: [ROLE] } });
  });

  it('offers the nights that are on, still ahead and within a week', () => {
    const event = (id: string, d: number, hour: number, extra: object = {}) => ({ id, name: id, at: at(d, hour), minutes: 120, size: 10, makeup: {}, team: null, note: '', off: false, version: 1, ...extra });
    const state = {
      poll: { title: 'Hub', mode: 'weekly' as const, tz: NY },
      raid: null,
      teams: [],
      events: [
        event('started', 13, 11), // under way at NOW: no longer ahead
        event('soonest', 13, 18),
        event('lastday', 20, 12), // exactly seven times 24 hours ahead
        event('toofar', 20, 13),
        event('calledoff', 14, 20, { off: true }),
      ],
    };
    expect(announceable(state, NOW).map(({ r, n }) => [r.name, n.night])).toEqual([
      ['soonest', '2026-12-13'],
      ['lastday', '2026-12-20'],
    ]);
  });
});
