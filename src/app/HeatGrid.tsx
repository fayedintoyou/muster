import { type CSSProperties, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import type { Grid } from '../core/grid';
import type { Tally } from '../core/best';
import type { Marks } from '../core/types';
import { formatMinute } from '../core/format';
import { GridFrame, type GridSegment, columnLabel, slotLabel } from './GridFrame';
import { glow } from './glow';

// Everyone's answers as lit panes: a slot glows warmer the more people are free (if needed counts as
// half), and a slot where everyone counted is free glows brightest. Hover or tap a pane to see who.
// The nights stay pinned under the tabs as the page scrolls past a tall grid. A grid too wide for the
// screen scrolls sideways inside its own frame instead, so it holds the nights and times there.
// Long stretches of empty hours on a wide/24-hour poll fold into a one-line strip that can be expanded.

/** Fold long stretches of empty hours on wide/all-day polls (12h+); short evening polls stay intact. */
const FOLD_POLL_MIN = 12 * 60;
const FOLD_EDGE_MIN = 180;
const FOLD_GAP_MIN = 240;

export function heatLevel(t: Tally | undefined, total: number): number {
  if (!t || total === 0) return 0;
  return (t.yes.length + t.maybe.length * 0.5) / total;
}

type RowRun = { kind: 'rows' | 'empty'; start: number; end: number };

/** Split rows into visible slices and folded empty stretches (leading, middle sleep gaps, trailing). */
export function foldEmptyRows(
  grid: Grid,
  tallies: Map<string, Tally>,
  selected?: string | null,
  outline?: Marks,
): RowRun[] {
  const n = grid.rows.length;
  if (n * grid.slotMinutes < FOLD_POLL_MIN) return [{ kind: 'rows', start: 0, end: n }];
  const active = grid.cells.map((row) =>
    row.some((slot) => {
      if (!slot) return false;
      const t = tallies.get(slot.key);
      return Boolean((t && t.yes.length + t.maybe.length > 0) || selected === slot.key || (outline && outline[slot.key]));
    }),
  );
  if (!active.some(Boolean)) return [{ kind: 'rows', start: 0, end: n }];

  const runs: RowRun[] = [];
  let i = 0;
  while (i < n) {
    if (!active[i]) {
      let j = i + 1;
      while (j < n && !active[j]) j++;
      const atEdge = i === 0 || j === n;
      const minMinutes = atEdge ? FOLD_EDGE_MIN : FOLD_GAP_MIN;
      if ((j - i) * grid.slotMinutes >= minMinutes) {
        runs.push({ kind: 'empty', start: i, end: j });
      } else {
        const prev = runs[runs.length - 1];
        if (prev && prev.kind === 'rows') prev.end = j;
        else runs.push({ kind: 'rows', start: i, end: j });
      }
      i = j;
    } else {
      let j = i + 1;
      while (j < n && active[j]) j++;
      const prev = runs[runs.length - 1];
      if (prev && prev.kind === 'rows') prev.end = j;
      else runs.push({ kind: 'rows', start: i, end: j });
      i = j;
    }
  }
  return runs;
}

function bandRange(grid: Grid, fromRow: number, toRow: number): string {
  const a = grid.rows[fromRow].minute;
  const b = grid.rows[toRow - 1].minute + grid.slotMinutes;
  return `${formatMinute(a)}–${formatMinute(b)}`;
}

export function HeatGrid({
  grid,
  tallies,
  total,
  selected,
  onSelect,
  onHover,
  outline,
}: {
  grid: Grid;
  tallies: Map<string, Tally>;
  total: number;
  selected: string | null;
  onSelect: (key: string | null) => void;
  onHover: (key: string | null) => void;
  /** One person's answers to trace over the panes. */
  outline?: Marks;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  const [showEmpty, setShowEmpty] = useState(false);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWide((el.firstElementChild?.scrollWidth ?? 0) > el.clientWidth + 1);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    // The grid can widen on its own (a late font) while the frame keeps its size.
    if (el.firstElementChild) seen.observe(el.firstElementChild);
    return () => seen.disconnect();
  }, [grid]);

  const runs = foldEmptyRows(grid, tallies, selected, outline);
  const canFold = runs.some((r) => r.kind === 'empty');
  const segments: GridSegment[] | undefined = !canFold
    ? undefined
    : showEmpty
      ? [
          {
            kind: 'band',
            key: 'hide-empty',
            content: (
              <button key="hide-empty" type="button" className="empty-band" onClick={() => setShowEmpty(false)}>
                showing empty hours · <span className="empty-band-act">hide</span>
              </button>
            ),
          },
          { kind: 'rows', start: 0, end: grid.rows.length },
        ]
      : runs.map((r) =>
          r.kind === 'rows'
            ? { kind: 'rows', start: r.start, end: r.end }
            : {
                kind: 'band',
                key: `empty-${r.start}-${r.end}`,
                content: (
                  <button
                    key={`empty-${r.start}-${r.end}`}
                    type="button"
                    className="empty-band"
                    onClick={() => setShowEmpty(true)}
                  >
                    {bandRange(grid, r.start, r.end)} · none free · <span className="empty-band-act">show</span>
                  </button>
                ),
              },
        );

  return (
    <div ref={wrap} className="heat-wrap" data-wide={wide || undefined} onPointerLeave={() => onHover(null)}>
      <GridFrame
        grid={grid}
        className="heat"
        segments={segments}
        renderCell={(slot) => {
          const t = tallies.get(slot.key);
          const free = t ? t.yes.length + t.maybe.length : 0;
          const level = heatLevel(t, total);
          const everyone = total > 0 && free === total;
          return (
            <button
              type="button"
              className="cell"
              data-key={slot.key}
              data-everyone={everyone || undefined}
              data-selected={selected === slot.key || undefined}
              data-outline={outline ? (outline[slot.key] ?? 0) : undefined}
              style={{ '--heat': level.toFixed(3), '--pane': glow(Math.pow(level, 0.85)) } as CSSProperties}
              aria-label={`${slotLabel(grid, slot)}: ${free} of ${total} free`}
              aria-pressed={selected === slot.key}
              onPointerEnter={(e) => e.pointerType === 'mouse' && onHover(slot.key)}
              onClick={() => onSelect(selected === slot.key ? null : slot.key)}
            />
          );
        }}
      />
    </div>
  );
}

// A small copy of the grid that stays under the tabs once the big one has scrolled away, so tracing someone
// from far down the people list still shows when they're free. Tapping it goes back up to the big grid.
export function HeatGlance({
  grid,
  tallies,
  total,
  outline,
  label,
  target,
}: {
  grid: Grid;
  tallies: Map<string, Tally>;
  total: number;
  outline?: Marks;
  label: string;
  /** The big grid: the glance shows while it's out of view, and a tap scrolls back to it. */
  target: RefObject<HTMLElement | null>;
}) {
  const [shown, setShown] = useState(false);
  const self = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = target.current;
    const glance = self.current;
    if (!el || !glance) return;
    // Shown once what's left of the big grid fits under the glance, so it covers that rather than
    // leaving the bottom rows peeking out under the frozen nights. A grid too wide for the screen keeps
    // its nights inside its own frame, so the glance takes over as soon as that frame's top goes under
    // the tabs. Measured each time: while its tab is hidden, or on a desktop where it never shows,
    // everything measures zero.
    let frame = 0;
    const check = () => {
      frame = 0;
      const box = el.getBoundingClientRect();
      const tabs = glance.offsetTop;
      const under = tabs + glance.offsetHeight;
      const wide = el.querySelector('.heat-wrap[data-wide]');
      const gone = box.bottom < under || (wide !== null && wide.getBoundingClientRect().top < tabs - 1);
      setShown(box.height > 0 && under > 0 && gone);
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    check();
    addEventListener('scroll', later, { passive: true });
    const seen = new ResizeObserver(later);
    seen.observe(el);
    return () => {
      removeEventListener('scroll', later);
      seen.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [target]);
  const runs = foldEmptyRows(grid, tallies, null, outline);
  const visibleCells = runs.flatMap((r) => (r.kind === 'rows' ? grid.cells.slice(r.start, r.end) : []));
  const rowCount = visibleCells.length;
  // At most about 140px of rows however long the night: past 35 rows they go thinner and lose their gaps.
  const rowGap = rowCount <= 35 ? 1 : 0;
  const rowPx = Math.min(9, (140 - rowGap * (rowCount - 1)) / Math.max(1, rowCount));
  return (
    <button
      type="button"
      ref={self}
      className="heat-glance"
      data-shown={shown || undefined}
      tabIndex={shown ? 0 : -1}
      aria-hidden={!shown}
      aria-label={`${label} Back to the grid.`}
      onClick={() => target.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
    >
      <span className="heat-glance-label">{label}</span>
      <span
        className="heat-glance-grid"
        style={{ '--cols': grid.columns.length, '--row': `${rowPx.toFixed(2)}px`, '--row-gap': `${rowGap}px` } as CSSProperties}
      >
        {grid.columns.map((_, col) => (
          <span key={`d${col}`} className="heat-glance-day">
            {columnLabel(grid, col).weekday}
          </span>
        ))}
        {visibleCells.flatMap((row, r) =>
          row.map((slot, col) =>
            slot ? (
              <span
                key={slot.key}
                data-outline={outline ? (outline[slot.key] ?? 0) : undefined}
                style={{ background: glow(Math.pow(heatLevel(tallies.get(slot.key), total), 0.85)) }}
              />
            ) : (
              <span key={`x${r}-${col}`} data-empty />
            ),
          ),
        )}
      </span>
    </button>
  );
}
