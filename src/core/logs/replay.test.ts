import { expect, it } from 'vitest';
import { continuous, position, type Track } from './replay';

// The 100 ms stale interval is shorter than the frame spacing used to draw the trail.
it('breaks the trail even when animation frames skip a gap or a death', () => {
  const track: Track = { id: 1, life: [], power: [], points: [[0, 10, 20, 80], [3600, 90, 80, 50], [4800, 20, 30, 60]] };
  expect(position(track, 3500)?.x).toBe(10);
  expect(position(track, 3550)?.stale).toBe(true);
  expect(continuous(track, 2300, 3800)).toBe(false);
  expect(continuous(track, 3600, 4800)).toBe(true);
  track.life = [[4000, false], [4100, true]];
  expect(continuous(track, 3600, 4800)).toBe(false);
  expect(position(track, 4200)).toBeUndefined();
});
