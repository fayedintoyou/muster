// Where the names on the replay's field go: next to their markers, inside the field and never on each other.

export interface Label { id: number; x: number; y: number; width: number }
export interface Placed { left: number; top: number; slot: number }
interface Field { w: number; h: number }

const HEIGHT = 22;
const EDGE = 4;
/** The line at the top of the field belongs to what is being cast. */
const TOP = 30;
/** Half a marker with its ring and a little air. */
const MARKER = 17;

// Offsets from the marker to the name's middle: touching it first, then further out, where a line joins the two.
const near = (w: number): [number, number][] => {
  const side = MARKER + 3 + w / 2, gap = MARKER + HEIGHT / 2;
  return [[0, gap], [0, -gap], [side, 0], [-side, 0], [side * 0.7, gap], [-side * 0.7, gap], [side * 0.7, -gap], [-side * 0.7, -gap]];
};
const NEAR = 8;
const far = [56, 84, 112, 150].flatMap((r) => Array.from({ length: 8 }, (_, i): [number, number] => [Math.cos((i * Math.PI) / 4) * r * 1.4, Math.sin((i * Math.PI) / 4) * r]));

export const joined = (slot: number) => slot >= NEAR;

/** Labels are placed in the order given, so the first matters most; one with no room is left out. `before` is the last
 *  answer: a name keeps its place until another is clearly better, so names don't hop while people move. */
export function placeLabels(labels: Label[], markers: { x: number; y: number }[], field: Field, before: Map<number, Placed>): Map<number, Placed> {
  const out = new Map<number, Placed>();
  for (const { id, x, y, width } of labels) {
    const w = Math.min(width, field.w - 2 * EDGE);
    let best: (Placed & { cost: number }) | undefined;
    [...near(w), ...far].forEach(([dx, dy], slot) => {
      const left = Math.max(EDGE, Math.min(field.w - EDGE - w, x + dx - w / 2));
      const top = Math.max(TOP, Math.min(field.h - EDGE - HEIGHT, y + dy - HEIGHT / 2));
      for (const [other, p] of out) {
        const otherWidth = Math.min(labels.find((l) => l.id === other)!.width, field.w - 2 * EDGE);
        if (left < p.left + otherWidth + 3 && p.left < left + w + 3 && top < p.top + HEIGHT + 1 && p.top < top + HEIGHT + 1) return;
      }
      const covers = (m: { x: number; y: number }) => m.x > left - 12 && m.x < left + w + 12 && m.y > top - 12 && m.y < top + HEIGHT + 12;
      let cost = slot * 0.15 + (joined(slot) ? 3 : 0) + (covers({ x, y }) ? 12 : 0) - (before.get(id)?.slot === slot ? 2.5 : 0);
      for (const m of markers) if (covers(m)) cost += 1;
      if (!best || cost < best.cost) best = { left, top, slot, cost };
    });
    if (best) out.set(id, best);
  }
  return out;
}
