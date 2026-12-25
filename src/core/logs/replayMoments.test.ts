import { expect, it } from 'vitest';
import { momentWords, replayMoments } from './replayMoments';
import type { Replay, Sample, Track } from './replay';

const track = (id: number, life: Track['life'], health: [number, number][] = []): Track =>
  ({ id, life, power: [], points: health.map(([at, hp]): Sample => [at, 0, 0, hp]) });
const replay = (tracks: Track[], casts: Replay['casts'] = []): Replay => ({ tracks, casts, bosses: [], health: [] });
const words = (r: Replay) => replayMoments(r, r.tracks.map((t) => t.id)).map((m) => `${m.at / 1000} ${momentWords(m, (id) => `P${id}`)}`);

it('merges deaths within ten seconds, names one alone and says what was cast in the five seconds before', () => {
  const wipe = Array.from({ length: 15 }, (_, i) => track(i, [[60_000 + i * 700, false]]));
  const casts = [{ ability: 'Rotting Breath', times: [55_000, 81_000] }, { ability: 'Mycosis', times: [40_000, 80_100] }];
  expect(words(replay([...wipe, track(20, [[86_001, false]])], casts))).toEqual(['60 15 died after Rotting Breath', '86.001 P20 died']);
  // The log's second entry for a death is not another one.
  expect(words(replay([track(1, [[5000, false], [17_000, false]])]))).toEqual(['5 P1 died']);
});

it('counts a dip once at its lowest, only for someone who lived through it', () => {
  expect(words(replay([track(1, [], [[1000, 16], [2000, 15], [3000, 20], [4000, 8], [6000, 60], [30_000, 12], [31_000, 90]])]))).toEqual(['4 P1 seen at 8%', '30 P1 seen at 12%']);
  expect(words(replay([track(1, [[5000, false]], [[4000, 8]])]))).toEqual(['5 P1 died']);
  // Each life on its own: a dip before a death doesn't hide the one after a resurrection, nor count as survived.
  expect(words(replay([track(1, [[2000, false], [6000, true]], [[1000, 5], [7000, 10], [8000, 80]])]))).toEqual(['2 P1 died', '7 P1 seen at 10%']);
  expect(words(replay([track(1, [[12_000, false], [20_000, true]], [[1000, 8], [21_000, 90]])]))).toEqual(['12 P1 died']);
  const between = [{ ability: 'Blast', times: [4000] }];
  expect(words(replay([track(1, [], [[1000, 12], [2000, 90]]), track(2, [], [[6000, 5], [7000, 90]])], between))).toEqual(['6 2 seen at 15% or under']);
  const casts = [{ ability: 'A', times: [6000] }, { ability: 'B', times: [14_000] }];
  expect(words(replay([track(1, [], [[10_000, 12], [11_000, 90], [15_000, 2]])], casts))).toEqual(['15 P1 seen at 2% after B']);
  expect(words(replay([track(1, [], [[1000, 9], [2000, 80]]), track(2, [], [[6000, 5], [7000, 80]]), track(3, [], [[6001, 5], [7000, 80]])]))).toEqual(['6 2 seen at 15% or under', '6.001 P3 seen at 5%']);
});

it('keeps six in time order, deaths before dips, and none for a quiet pull', () => {
  const lows = track(1, [], [14, 3, 13, 2].flatMap((hp, i): [number, number][] => [[i * 20_000, hp], [i * 20_000 + 5000, 100]]));
  const dead = [2, 3, 4, 5].map((id) => track(id, [[id * 15_000, false]]));
  expect(words(replay([lows, ...dead]))).toEqual(['20 P1 seen at 3%', '30 P2 died', '45 P3 died', '60 P4 died', '60 P1 seen at 2%', '75 P5 died']);
  expect(words(replay([track(1, [], [[0, 100]])]))).toEqual([]);
});
