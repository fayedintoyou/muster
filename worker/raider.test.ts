import { describe, expect, it } from 'vitest';
import { raider } from './raider';
import type { Person, PollState } from '../src/core/types';

const me: Person = {
  id: 'member',
  name: 'Sage',
  cls: 'mage',
  specs: ['frost'],
  roles: ['dps'],
  level60: true,
  spec: '',
  note: '',
  marks: { 'w3/1200': 1 },
  hasPassword: false,
  discord: true,
  alts: [],
  updated: 0,
};
const state: PollState = {
  poll: {
    id: 'abcdefgh',
    title: 'Guild',
    mode: 'weekly',
    days: ['w2', 'w3'],
    tz: 'America/Chicago',
    start: 1200,
    end: 120,
    slot: 30,
    notes: '',
    realm: '',
    roles: ['dps'],
    classes: ['mage'],
    length: 60,
    size: 0,
    makeup: {},
    closed: false,
    discordOnly: true,
    created: 0,
    updated: 0,
  },
  people: [me],
  raid: null,
  teams: [],
  events: [],
  signups: {},
  groups: {},
  layouts: {},
  officers: [],
  version: 1,
};

describe('Private raider controls', () => {
  it('explains the next step privately and respects a closed roster', () => {
    const closed = { ...state, poll: { ...state.poll, closed: true } };
    const guide = raider(closed, undefined, [], 'help');
    if (!('replace' in guide)) throw Error('expected private guide');
    expect(guide.replace.flags).toBe(64);
    expect(guide.replace.content).toContain('closed to new characters');
    expect(guide.replace.content).toContain('You can RSVP without it');
    expect(guide.replace.content!.length).toBeLessThanOrEqual(2000);
    expect(JSON.stringify(guide.replace.components)).not.toContain('r:join');
    expect(JSON.stringify(guide.replace.components)).toContain('r:claim');
    expect(raider(state, me, [], 'help')).toMatchObject({ replace: { content: expect.stringContaining('linked as **Sage**') } });
  });
  it('keeps the original weekly night through midnight and leaves other days alone', () => {
    const marks = { 'w3/1200': 1, 'w2/1410': 2, 'w2/1440': 2, 'w2/1470': 2 };
    expect(raider(state, me, [], 'range:w2:2', '', { from: '23:30', to: '01:00' })).toMatchObject({ save: { marks } });
    expect(raider(state, { ...me, marks }, [], 'range:w2:0', '', { from: '00:00', to: '01:00' })).toEqual({
      save: { marks: { 'w3/1200': 1, 'w2/1410': 2 } },
      next: 'day:w2',
    });
    expect(me.marks).toEqual({ 'w3/1200': 1 });
  });
  it('rejects off-grid ranges and days removed while a modal is open', () => {
    for (const action of ['range:w2:1', 'range:w1:1']) {
      expect(raider(state, me, [], action, '', { from: '20:15', to: '21:00' })).not.toHaveProperty('save');
    }
  });
  it('paginates the entire guild without public mentions or leaking standing notes', () => {
    const people = Array.from({ length: 150 }, (_, i) => ({
      ...me,
      id: String(i),
      name: 'Raider ' + i + 'x'.repeat(19),
      note: 'secret',
    }));
    let text = '';
    for (let page = 0; page < 10; page++) {
      const result = raider({ ...state, people }, me, [], 'group:w3:' + page);
      if (!('replace' in result)) throw Error('expected private menu');
      expect(result.replace.flags).toBe(64);
      expect(result.replace.allowed_mentions).toEqual({ parse: [] });
      expect(result.replace.content!.length).toBeLessThanOrEqual(2000);
      text += result.replace.content;
      if (!JSON.stringify(result.replace.components).includes('"Next"')) break;
    }
    expect(text).toContain('Raider 149');
    expect(text).not.toContain('secret');
  });
  it('shows conditional attendance and uses the requested raid duration', () => {
    const people = [{ ...me, marks: { 'w2/1200': 2 as const, 'w2/1230': 1 as const } }];
    const result = raider({ ...state, people }, me, [], 'best', '', { length: '60' });
    expect(result).toMatchObject({ replace: { content: expect.stringContaining('Sage · if needed') } });
  });
});
