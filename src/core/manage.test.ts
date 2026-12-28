import { describe, expect, it } from 'vitest';
import { type ManageInput, manageId, manageList, managedPlayers, parseManageId, seatEffect } from './manage';
import type { Signup } from './signup';
import type { Person } from './types';

const person = (id: string, roles: string[]): Person => ({ id, name: id, cls: 'warrior', specs: [], roles, alts: [], marks: {} }) as unknown as Person;

function input(people: Person[], size: number, makeup: Record<string, number>, moves: ManageInput['event']['moves'] = {}): ManageInput {
  const signups: Record<string, Signup> = Object.fromEntries(people.map((p, i) => [p.id, { status: 'in', at: i }]));
  return {
    poll: 'abcdefgh',
    owner: 'raid',
    night: '2026-12-30',
    settings: { size, makeup, slot: 15, roles: ['tank', 'healer', 'dps'], mode: 'dates' },
    name: 'Night',
    start: 0,
    people,
    team: null,
    raid: { start: '2026-12-30/1200', minutes: 120 },
    event: { people: signups, moves },
  };
}

describe('what a seat would do', () => {
  it('moves a flexible player to another role rather than off the raid', () => {
    const i = input([person('flex', ['tank', 'dps']), person('tank', ['tank'])], 2, { tank: 1 });
    expect(seatEffect(i, 'tank', 'seat')).toEqual({ seated: true, displaced: [], promoted: [] });
  });

  it('names who a full role would push off', () => {
    const i = input([person('a', ['tank']), person('b', ['tank'])], 2, { tank: 1 });
    expect(seatEffect(i, 'b', 'seat')).toEqual({ seated: true, displaced: ['a'], promoted: [] });
  });

  it('finds no seat when an organizer filled it, or the raid seats no such role', () => {
    const held = input([person('a', ['tank']), person('b', ['tank'])], 2, { tank: 1 }, { a: 'seat' });
    expect(seatEffect(held, 'b', 'seat').seated).toBe(false);
    const noDps = input([person('a', ['dps'])], 2, { tank: 1, healer: 1 });
    expect(seatEffect(noDps, 'a', 'seat').seated).toBe(false);
  });

  it('hands a removed or benched player’s seat to the next, without changing what it was given', () => {
    const i = input([person('a', ['dps']), person('b', ['dps'])], 1, {});
    expect(seatEffect(i, 'a', null).promoted).toEqual(['b']);
    expect(seatEffect(i, 'a', 'bench')).toEqual({ seated: false, displaced: [], promoted: ['b'] });
    expect(Object.keys(i.event.people)).toEqual(['a', 'b']);
    expect(i.event.moves).toEqual({});
  });
});

describe('the picker', () => {
  const crowd = Array.from({ length: 51 }, (_, i) => person(`p${i}`, ['dps']));
  const options = (page: number) => {
    const view = manageList(input(crowd, 40, {}), page, 7);
    const all = (view.components as { components: { type: number; options?: { value: string }[] }[] }[]).flatMap((r) => r.components);
    return all.find((c) => c.type === 3)!.options!.map((o) => o.value);
  };

  it('offers everyone once, 25 to a page, and keeps a page number in range', () => {
    expect([options(0).length, options(1).length, options(2).length]).toEqual([25, 25, 1]);
    expect([0, 1, 2].flatMap(options)).toEqual(managedPlayers(input(crowd, 40, {})).map((p) => p.id));
    expect(options(9)).toEqual(options(2));
  });

  it('reads back the ids it writes, within Discord’s 100 characters', () => {
    const id = manageId({ poll: 'abcdefgh', owner: 'abcdefgh', night: '2026-12-30' }, 'remove', 3, 123456789, 'abcdefgh');
    expect(id.length).toBeLessThanOrEqual(100);
    expect(parseManageId(id)).toMatchObject({ op: 'remove', page: 3, version: 123456789, person: 'abcdefgh' });
    expect(parseManageId(id.replace('remove', 'destroy'))).toBeNull();
  });
});
