import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Team } from '../core/team';
import { teamRuns } from '../core/teamview';
import type { Poll, PollState } from '../core/types';
import { type Board, Roster } from './Roster';

// The real module, with the page's calls to teamRuns counted: each one reads every team and event.
vi.mock(import('../core/teamview'), async (original) => {
  const real = await original();
  return { ...real, teamRuns: vi.fn(real.teamRuns) };
});

// A team's sheet stood open as the page draws (`open` is the roster's first state to start as null), and what it is given.
const sheet = vi.hoisted(() => ({ open: false, board: undefined as unknown }));
vi.mock(import('react'), async (original) => {
  const real = await original();
  const useState = (initial?: unknown) => {
    const start = initial === null && sheet.open ? { kind: 'team', id: 'ember' } : initial;
    if (initial === null) sheet.open = false;
    return real.useState(start);
  };
  return { ...real, useState } as unknown as typeof real;
});
vi.mock(import('./TeamSheet'), async (original) => ({
  ...(await original()),
  TeamSheet: ({ board }) => {
    sheet.board = board;
    return null as never;
  },
}));

const poll = { id: 'p', title: 'Guild raid', mode: 'weekly', tz: 'UTC', realm: '', slot: 30, start: 0, classes: [], roles: ['tank', 'healer', 'dps'], discordOnly: false } as unknown as Poll;
const person = (id: string) => ({ id, name: id, cls: 'warrior', spec: '', specs: ['arms'], roles: ['dps'], alts: [], marks: { 'w4/1200': 2 }, note: '' });
const people = Array.from({ length: 12 }, (_, i) => person(`raider${i}`));
const team = (id: string, more: Partial<Team> = {}): Team =>
  ({ id, name: id, size: 0, makeup: {}, closed: false, members: people.map((p) => p.id), raid: { start: 'w4/1200', minutes: 180, skips: [], version: 1 }, ...more });
const teams = [team('ember'), team('ash'), team('coal'), team('spark', { parent: 'ember', members: ['raider0', 'raider1'] })];
const state = { poll, people, raid: null, teams, events: [], signups: {}, version: 1 } as unknown as PollState;

const render = (at: string) => {
  vi.mocked(teamRuns).mockClear();
  const none = async () => {};
  const html = renderToStaticMarkup(
    createElement(Roster, { poll, state, grid: {} as never, zone: 'UTC', admin: 'officer', maker: true, meId: 'raider0', at, onAt: () => {}, onState: () => {}, onPerson: () => {}, onRemove: none, onAbsences: () => {}, onOpenRaid: () => {}, onHours: () => {} }),
  );
  return { html, asked: vi.mocked(teamRuns).mock.calls.map(([, t]) => t.id).sort() };
};

describe('roster', () => {
  it('works out each team’s runs once a render, not once more for every person listed on it', () => {
    for (const at of ['ember', 'guild']) {
      const { html, asked } = render(at);
      expect(html).toContain(at === 'guild' ? 'team-row' : 'raider11');
      expect(asked).toEqual(['ash', 'coal', 'ember', 'spark']);
    }
  });

  it('gives an open sheet a team’s next night as it is now, not as it was when the page last drew', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-10T19:00:00Z'), toFake: ['Date'] }); // a Thursday, an hour before
    try {
      sheet.open = true;
      render('guild');
      const next = () => (sheet.board as Board).runs('ember')[0].next!.night;
      expect(next()).toBe('2026-12-10');
      vi.setSystemTime(Date.parse('2026-12-10T23:05:00Z')); // over, and nothing has drawn the page again
      expect(next()).toBe('2026-12-17');
    } finally {
      vi.useRealTimers();
    }
  });
});
