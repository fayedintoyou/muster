import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { raidsOf } from '../core/event';
import { formatTime } from '../core/format';
import { eventKey } from '../core/signup';
import type { Team } from '../core/team';
import type { Poll, PollState } from '../core/types';
import { RaidCalendar, calendarBoard, entryState } from './RaidCalendar';

// Sunday 13 December 2026, noon, everything in UTC. Weekly slot keys: w4 is Thursday, 1200 is 20:00.
const NOW = Date.UTC(2026, 11, 13, 12);
const ZONE = 'UTC';
const poll = { id: 'p', title: 'Guild raid', mode: 'weekly', tz: ZONE, slot: 30, created: 0, updated: 0 } as unknown as Poll;

const team = (id: string, name: string, start: string, skips: string[] = []): Team =>
  ({ id, name, size: 10, makeup: {}, closed: false, members: [], raid: { start, minutes: 120, skips, version: 1 } }) as unknown as Team;

function setup(teams: Team[], signups: PollState['signups'] = {}) {
  const state = { poll, people: [], raid: null, teams, events: [], signups, groups: {}, layouts: {}, officers: [], version: 1 } as unknown as PollState;
  return { poll, state, raids: raidsOf(state, []), zone: ZONE, now: NOW };
}

const render = (args: ReturnType<typeof setup>, meId?: string) =>
  renderToStaticMarkup(createElement(RaidCalendar, { ...args, meId, onPick: () => {} }));
const count = (html: string, pattern: RegExp) => html.match(new RegExp(pattern, 'g'))?.length ?? 0;

describe('raid calendar board', () => {
  it('groups the coming weeks from this Sunday, named and dated', () => {
    const board = calendarBoard(setup([team('ember', 'Ember', 'w4/1200', ['2026-12-17'])]))!;
    expect(board.weeks.map((w) => w.label)).toEqual(['this week', 'next week', '', '']);
    expect(board.weeks[0].range).toBe('Dec 13 – 19');
    expect(board.weeks[2].range).toBe('Dec 27 – Jan 2');
    expect(board.weeks.every((w) => w.days.length === 7 && w.days[0].weekday === 0)).toBe(true);
    expect(board.weeks[0].days.filter((d) => d.today).map((d) => d.key)).toEqual(['2026-12-13']);
    expect(board.total).toBe(4);
  });

  it('shows two weeks at least, and nothing when no night is coming', () => {
    expect(calendarBoard(setup([]))).toBeNull();
    expect(render(setup([]))).toBe('');
  });

  it('writes each night as its local time, name and the viewer’s answer, with no dots', () => {
    const args = setup([team('ember', 'Ember', 'w4/1200')], {
      [eventKey('ember', '2026-12-17')]: { people: { me: { status: 'tentative', at: 1 } }, moves: {} },
      [eventKey('ember', '2026-12-24')]: { people: { me: { status: 'in', at: 1 } }, moves: {} },
    } as unknown as PollState['signups']);
    const html = render(args, 'me');
    expect(html).toContain('class="cal-details board"');
    expect(html).not.toContain('<details');
    expect(html).not.toContain('cal-dot');
    expect(html).toContain(`<span class="cal-time">${formatTime(Date.UTC(2026, 11, 17, 20), ZONE)}</span>`);
    expect(html).toContain('<span class="cal-name">Ember</span>');
    expect(html).toContain('<span class="cal-state">maybe</span>');
    expect(html).toContain('<span class="cal-state">in</span>');
    expect(html).toMatch(/data-mine="tentative"[^>]*aria-label="Ember, Thursday Dec 17, [^"]+, you’re a maybe"/);
    expect(count(html, /class="cal-day"/)).toBe(4 * 7);
    expect(count(html, /data-today="true"/)).toBe(1);
    expect(html).toContain('this week <span class="cal-range">Dec 13 – 19</span>');
  });

  it('keeps a called-off night findable and says so in words', () => {
    const html = render(setup([team('ember', 'Ember', 'w4/1200', ['2026-12-17'])]));
    expect(count(html, /data-off="true"/)).toBe(1);
    expect(html).toMatch(/data-off="true"[^>]*aria-label="Ember, Thursday Dec 17, [^"]+, called off"/);
    expect(html).toContain('<span class="cal-state">called off</span>');
    expect(entryState({ off: true, mine: 'in' })).toBe('called off');
  });

  it('folds a busy day to two nights and a count, keeping every night in the page', () => {
    const teams = ['a', 'b', 'c', 'd'].map((id, i) => team(id, `Team ${id}`, `w4/${1080 + i * 30}`));
    const html = render(setup(teams));
    const first = html.indexOf('aria-label="Team a, Thursday Dec 17');
    const dec17 = html.slice(html.lastIndexOf('<button', first), html.indexOf('more on Thursday Dec 17'));
    expect(count(dec17, /class="cal-entry"/)).toBe(4);
    expect(count(dec17, /data-extra="true"/)).toBe(2);
    expect(html).toContain('>+2 more</button>');
    expect(html).toMatch(/aria-expanded="false" aria-label="2 more on Thursday Dec 17"/);
    // Sorted by time within the day.
    expect(dec17.indexOf('Team a')).toBeLessThan(dec17.indexOf('Team d'));
  });

  it('says when a week shown has nothing planned', () => {
    // A night three weeks out stretches the board; the weeks between are empty.
    const event = { id: 'pug', name: 'Pug night', at: Date.UTC(2026, 11, 30, 20), minutes: 120, size: 10, makeup: {}, team: null };
    const args = setup([]);
    const state = { ...args.state, events: [event] } as unknown as PollState;
    const html = render({ ...args, state, raids: raidsOf(state, []) });
    expect(count(html, /class="cal-none">nothing planned/)).toBe(2);
    expect(count(html, /class="cal-entry"/)).toBe(1);
  });

  it('shows the way to nights that are all past the six weeks, with no empty grid', () => {
    const at = (d: number, h: number) => ({ name: 'Far run', at: Date.UTC(2027, 1, d, h), minutes: 120, size: 10, makeup: {}, team: null });
    const events = [{ id: 'far2', ...at(10, 22) }, { id: 'far1', ...at(10, 19) }, { id: 'far3', ...at(12, 20) }];
    const args = setup([]);
    const state = { ...args.state, events } as unknown as PollState;
    const board = calendarBoard({ ...args, state, raids: raidsOf(state, []) })!;
    expect(board.weeks).toHaveLength(0);
    expect(board.beyond.count).toBe(3);
    expect(board.beyond.first?.owner).toBe('far1');
    const html = render({ ...args, state, raids: raidsOf(state, []) });
    expect(html).toContain('Far run, Feb 10</button>');
    expect(html).not.toContain('class="cal"');
  });

  it('says standby, not in, on a night the viewer has no seat for', () => {
    // A raid of one: the first to sign up is seated, the second waits.
    const one = { ...team('solo', 'Solo', 'w4/1200'), size: 1 } as unknown as Team;
    const people = ['a', 'me'].map((id) => ({ id, name: id, cls: 'mage', specs: ['frost'], roles: ['dps'], level60: true }));
    const signups = { [eventKey('solo', '2026-12-17')]: { people: { a: { status: 'in', at: 1 }, me: { status: 'in', at: 2 } }, moves: {} } } as unknown as PollState['signups'];
    const args = setup([one], signups);
    const state = { ...args.state, people } as unknown as PollState;
    const html = render({ ...args, state, raids: raidsOf(state, []) }, 'me');
    expect(html).toMatch(/data-mine="in"[^>]*data-seat="standby"[^>]*aria-label="Solo, Thursday Dec 17, [^"]+, you’re in, on standby"/);
    expect(html).toContain('<span class="cal-state">standby</span>');
    expect(render({ ...args, state, raids: raidsOf(state, []) }, 'a')).toContain('<span class="cal-state">in</span>');
  });

  it('never drops a night past the six weeks drawn: it names the soonest one and counts the rest', () => {
    const at = (d: number) => ({ name: 'Far run', at: Date.UTC(2027, 1, d, 20), minutes: 120, size: 10, makeup: {}, team: null });
    const events = [{ id: 'far1', ...at(10) }, { id: 'far2', ...at(17) }];
    const args = setup([team('ember', 'Ember', 'w4/1200')]);
    const state = { ...args.state, events } as unknown as PollState;
    const board = calendarBoard({ ...args, state, raids: raidsOf(state, []) })!;
    expect(board.weeks).toHaveLength(4);
    expect(board.beyond.count).toBe(2);
    expect(board.beyond.first?.owner).toBe('far1');
    const html = render({ ...args, state, raids: raidsOf(state, []) });
    expect(html).toContain('Far run, Feb 10</button>');
    expect(html).toContain('and 1 more');
  });
});
