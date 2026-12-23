/** Warcraft Logs' zone ids for the Forever raids (Onyxia, Hyjal Summit, Barrow Deeps): the nights list shows reports from these only. */
export const FOREVER_RAID_ZONES: readonly number[] = [3001, 3002, 3003];

const names = new Map([[3001, 'Onyxia'], [3002, 'Hyjal Summit'], [3003, 'Barrow Deeps']]);

/** One night keeps its original fight IDs, even if the raid moved between instances. */
export function raidLabel(report: { zoneId: number; zoneName: string }, detected: number[]): string | undefined {
  if (detected.length > 1) return detected.map(id => names.get(id)).join(' · ');
  if (FOREVER_RAID_ZONES.includes(report.zoneId)) return report.zoneName || names.get(report.zoneId);
  return names.get(detected[0]);
}
