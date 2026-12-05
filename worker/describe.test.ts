import { describe, expect, it } from 'vitest';
import { describePoll } from './describe';
import type { Poll } from '../src/core/types';
import type { Team } from '../src/core/team';
import type { OneOff } from '../src/core/event';

const base: Poll = {
  id: 'abcdefgh',
  title: 'Raid nights',
  notes: '',
  mode: 'weekly',
  days: ['w2', 'w4'],
  start: 1200,
  end: 60,
  slot: 30,
  tz: 'America/New_York',
  realm: 'America/Chicago',
  roles: [],
  length: 180,
  created: 0,
  updated: 0,
};
const NOW = Date.UTC(2026, 10, 25, 5, 37);

describe('link previews', () => {
  it('describe a fresh weekly availability workspace in its own zone', () => {
    expect(describePoll(base, 0, NOW).description).toBe(
      'Weekly · Tue, Thu · 8pm–1am EST · No one on the roster yet. Mark your availability, build raid teams, and sign up for raids.',
    );
  });

  it('collapse all 7 days into Every day for a fresh workspace', () => {
    expect(
      describePoll({ ...base, days: ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w0'], start: 0, end: 0 }, 3, NOW).description,
    ).toBe('Every day · all 24 hours · 3 people. Mark your availability, build raid teams, and sign up for raids.');
  });

  it('describe a few dates, or a range of many', () => {
    const few = describePoll({ ...base, mode: 'dates', days: ['2026-12-01', '2026-12-03'] }, 1, NOW);
    expect(few.description).toMatch(/^Tue Dec 1, Thu Dec 3 · 8pm–1am EST · 1 person\./);
    const many = describePoll(
      { ...base, mode: 'dates', days: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-08'] },
      12,
      NOW,
    );
    expect(many.description).toMatch(/^Tue Dec 1 – Tue Dec 8 \(4 dates\) · .* · 12 people\./);
  });

  it('describe an active guild hub with teams and upcoming raids', () => {
    const team: Team = { id: 'murky1', name: 'Murky', members: [], size: 10, makeup: { tank: 2, healer: 3 }, closed: false, raid: null };
    const event: OneOff = {
      id: 'ev1234',
      name: 'Murky — Barrow Deeps',
      at: Date.UTC(2026, 11, 15, 2, 0), // Mon Dec 14 8pm CST / 9pm EST
      minutes: 120,
      size: 10,
      makeup: { tank: 2, healer: 3 },
      team: 'murky1',
      note: '',
      off: false,
      version: 1,
    };
    const preview = describePoll(
      { poll: { ...base, title: 'Lava Lash - Raid Roster' }, count: 24, people: 28, teams: [team], events: [event], raid: null },
      NOW,
    );
    expect(preview.title).toBe('Lava Lash - Raid Roster');
    expect(preview.description).toBe(
      '28 people · 1 team · Next raid: Murky — Barrow Deeps (Mon Dec 14, 8pm CST). Sign up for raids, check team rosters, and update your availability.',
    );
  });

  it('describe a deep-linked raid night with its title, server time, and size', () => {
    const event: OneOff = {
      id: 'ev1234',
      name: 'Murky — Barrow Deeps',
      at: Date.UTC(2026, 11, 15, 2, 0), // Mon Dec 14 8pm CST
      minutes: 120,
      size: 10,
      makeup: { tank: 2, healer: 3 },
      team: null,
      note: '',
      off: false,
      version: 1,
    };
    const preview = describePoll(
      { poll: { ...base, title: 'Lava Lash - Raid Roster' }, count: 28, people: 28, teams: [], events: [event], raid: null },
      NOW,
      { raid: 'ev1234', night: '2026-12-14' },
    );
    expect(preview.title).toBe('Murky — Barrow Deeps · Lava Lash - Raid Roster');
    expect(preview.description).toBe(
      'Mon Dec 14 · 8–10pm CST · 10-man. Sign up with your role or spec, add a note, and check the lineup.',
    );
  });
});
