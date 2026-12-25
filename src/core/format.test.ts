import { describe, expect, it, vi } from 'vitest';
import { formatDate } from './format';

describe('date labels', () => {
  it('build one formatter for each style, however many dates they name', () => {
    const nights = Array.from({ length: 31 }, (_, i) => ({ y: 2027, m: 9, d: i + 1 }));
    const built = vi.spyOn(Intl, 'DateTimeFormat');
    const said = [1, 2].map(() => nights.map((n) => [formatDate(n), formatDate(n, 'long')]));
    const count = built.mock.calls.length;
    built.mockRestore();
    expect(count).toBe(2);
    // Each date still reads as a formatter of its own would say it, in either style.
    const fresh = (n: (typeof nights)[number], month: 'short' | 'long') =>
      new Intl.DateTimeFormat(undefined, { month, day: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(n.y, n.m - 1, n.d)));
    for (const round of said) expect(round).toEqual(nights.map((n) => [fresh(n, 'short'), fresh(n, 'long')]));
  });
});
