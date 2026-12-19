/** A rule needs this share of the group (rounded up) to have the row. */
export const GATE_SHARE_PERCENT = 70;

/** How many of a group of n must have a row: 70%, rounded up. With one picked player, that player. */
export const gate = (n: number) => Math.ceil((n * GATE_SHARE_PERCENT) / 100);
