// Checks that what's on screen can be read, at the page's own width and then at each of WIDTHS: Fraunces
// everywhere but the grids' day and time labels and the share link, nothing under 14px (12px on those
// labels), no transformed case, 4.5:1 contrast against what's painted behind (3:1 for something switched
// off), nothing sideways or cut off, and the rows that must stay on one line staying on one. While a sheet is
// open it's the sheet that's read, and it mustn't scroll sideways. At phone widths, the hub's pages, the rows
// of the roster and the raid list, everything tapped in a raid card and the pills in the people list are at
// least 44px tall.
// `renderedContrast` reads a piece of text's contrast off the screen's own pixels.
// run.mjs and bot.mjs call `typeCheck` wherever they take a screenshot; `typeReport` fails the run on
// anything found. With TYPE_REPORT=<file.json> it writes what it found there instead of failing.

import { appendFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export const WIDTHS = [320, 360, 390, 768, 1366];

const found = new Map();
const taps = {};
let screens = 0;

function inPage() {
  const AXIS = '.col-head, .row-head, .heat-glance-day, .street-times, .door, .cal-head, .cal-date, .logs-axis';
  const MONO = `${AXIS}, .share-link`;
  const out = [];
  const add = (kind, el, text, detail) =>
    out.push({ kind, where: describe(el), text: text.trim().slice(0, 60), detail });
  const describe = (el) => {
    const one = (e) => e.tagName.toLowerCase() + [...(e.classList ?? [])].map((c) => `.${c}`).join('');
    return el.parentElement ? `${one(el.parentElement)} > ${one(el)}` : one(el);
  };
  const rgba = (s) => {
    // Computed colours come back as rgb(), rgba() or, from color-mix, color(srgb r g b / a).
    const n = s.match(/-?[\d.]+(e-?\d+)?/g)?.map(Number) ?? [0, 0, 0, 0];
    const scale = s.startsWith('color(') ? 255 : 1;
    return [n[0] * scale, n[1] * scale, n[2] * scale, n[3] ?? 1];
  };
  // `top` painted on `under`, both [r, g, b, alpha].
  const over = (top, under) => {
    const a = top[3] + under[3] * (1 - top[3]);
    return [...[0, 1, 2].map((i) => (a ? (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a : 0)), a];
  };
  const lum = (c) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, k, i) => {
      const v = c[i] / 255;
      return sum + k * (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    }, 0);
  const contrast = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  // The text's colour and what's behind it, as painted at a point of `el`: every box in the stack under
  // the text, from `el` down to the page, with each element's opacity applied to all it holds.
  const painted = (el, x, y, text, own) => {
    const stack = document.elementsFromPoint(x, y);
    const from = stack.indexOf(el);
    // Between two letters of a drawn label the label isn't hit: take what comes before it in the page.
    const layers = from < 0 ? stack.filter((e) => e.compareDocumentPosition(el) & 4) : stack.slice(from);
    for (let e = el; e; e = e.parentElement) if (!layers.includes(e)) layers.push(e);
    // A pseudo-element with its own background (the "after midnight" tag) sits on it.
    let fg = own ? over(text, own) : text;
    let bg = own ?? [0, 0, 0, 0];
    for (const e of layers) {
      const s = getComputedStyle(e);
      const paint = e instanceof SVGElement && e.tagName !== 'svg' && e.tagName !== 'text' ? s.fill : s.backgroundColor;
      const fade = Number(s.opacity);
      const c = !paint || paint === 'none' ? [0, 0, 0, 0] : rgba(paint);
      if (!e.contains(el)) c[3] *= fade;
      fg = over(fg, c);
      bg = over(bg, c);
      if (e.contains(el)) {
        fg[3] *= fade;
        bg[3] *= fade;
      }
    }
    const night = [7, 6, 11, 1];
    return [over(fg, night), over(bg, night)];
  };
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const tour = document.querySelector('.tour-card');
  // An open sheet is modal: the page behind it is dimmed and inert, so the sheet is what's being read.
  const sheet = document.querySelector('dialog:modal');
  const front = tour ?? sheet;
  // elementsFromPoint skips what ignores the pointer (the map's labels), so nothing does while measuring.
  const solid = document.head.appendChild(document.createElement('style'));
  solid.textContent = '*, *::before, *::after { pointer-events: auto !important; }';

  // Measuring scrolls things into view; put every scroller back where it was.
  const scrolled = [document.scrollingElement, ...document.querySelectorAll('body *')]
    .filter((e) => e.scrollHeight > e.clientHeight || e.scrollWidth > e.clientWidth)
    .map((e) => [e, e.scrollLeft, e.scrollTop]);
  const restore = () => {
    for (const [e, left, top] of scrolled) e.scrollTo({ left, top, behavior: 'instant' });
  };

  const items = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walk.nextNode()); ) {
    const el = node.parentElement;
    if (!node.data.trim() || el.closest('.visually-hidden, option, optgroup, defs, style, script')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (rects.length && shown(el)) items.push({ el, text: node.data, range, rects });
  }
  for (const el of document.querySelectorAll('input:not([type=checkbox]), textarea, select')) {
    if (!shown(el) || el.closest('.visually-hidden')) continue;
    const value = el.tagName === 'SELECT' ? (el.selectedOptions[0]?.text ?? '') : el.value;
    const rects = [el.getBoundingClientRect()];
    if (value) items.push({ el, text: value, rects });
    else if (el.placeholder) items.push({ el, text: el.placeholder, rects, pseudo: '::placeholder' });
  }
  for (const el of document.querySelectorAll('body *')) {
    for (const pseudo of ['::before', '::after']) {
      const content = getComputedStyle(el, pseudo).content;
      if (!/^".+"$/.test(content) || !shown(el) || el.closest('.visually-hidden')) continue;
      items.push({ el, text: content.slice(1, -1), rects: [el.getBoundingClientRect()], pseudo });
    }
  }

  for (const { el, text, range, pseudo } of items) {
    // While the tour or a sheet is up it dims the page on purpose; its card is what's being read.
    if (front && !front.contains(el)) continue;
    const s = getComputedStyle(el, pseudo);
    const axis = Boolean(el.closest(AXIS));
    const family = s.fontFamily.split(',')[0].replace(/["']/g, '');
    if (/mono/i.test(family) && !el.closest(MONO)) add('mono', el, text, family);
    if (!/mono|Fraunces/i.test(family)) add('other-font', el, text, family);
    const svg = el instanceof SVGGraphicsElement;
    const size = parseFloat(s.fontSize) * (svg ? el.getScreenCTM().a : 1);
    if (size < (axis ? 12 : 14) - 0.05) add('small', el, text, `${size.toFixed(1)}px`);
    if (s.textTransform !== 'none') add('transform', el, text, s.textTransform);
    if (s.letterSpacing !== 'normal' && parseFloat(s.letterSpacing) > 0) add('tracked', el, text, s.letterSpacing);

    const off = Boolean(el.closest(':disabled, [data-off], [data-out]'));
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = range ? range.getClientRects()[0] : el.getBoundingClientRect();
    const x = Math.min(Math.max(r.left + Math.min(r.width / 2, 12), 1), innerWidth - 2);
    const y = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 2);
    const own = pseudo === '::before' || pseudo === '::after' ? rgba(s.backgroundColor) : null;
    const [fg, bg] = painted(el, x, y, rgba(svg ? s.fill : s.color), own);
    const ratio = contrast(fg, bg);
    if (ratio < (off ? 3 : 4.5)) {
      add('contrast', el, text, `${ratio.toFixed(2)}:1 ${s.color} on rgb(${bg.slice(0, 3).map(Math.round)})${off ? ' (off)' : ''}`);
    }
  }
  solid.remove();
  restore();

  // ---- Layout ----
  if (document.documentElement.scrollWidth > innerWidth) {
    add('sideways', document.body, 'page', `${document.documentElement.scrollWidth} > ${innerWidth}`);
  }
  // A sheet scrolls down, never across.
  if (sheet && sheet.scrollWidth > sheet.clientWidth + 1) add('sideways', sheet, 'sheet', `${sheet.scrollWidth} > ${sheet.clientWidth}`);
  const scrolls = (el) => {
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      if (getComputedStyle(e).overflowX !== 'visible') return e;
    }
    return null;
  };
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('.visually-hidden') || el instanceof SVGElement || !shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    if ((r.right > innerWidth + 0.5 || r.left < -0.5) && !scrolls(el)) {
      add('offscreen', el, el.textContent, `${Math.round(r.left)}..${Math.round(r.right)} of ${innerWidth}`);
    }
    const s = getComputedStyle(el);
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    // The trace hint is one line by design: wrapping would move the grid under a finger.
    const cut = ownText && el.scrollWidth > el.clientWidth + 1 && el.clientWidth && s.overflowX !== 'visible';
    if (cut && !el.matches('.group-hint')) {
      add('cut', el, el.textContent, `${el.scrollWidth} in ${el.clientWidth}`);
    }
    if (el.matches('button, a, .chip, .col-head, .row-head, .door, .share-link') && el.clientWidth) {
      for (const child of [el, ...el.querySelectorAll('span, strong')]) {
        if (child.closest('.visually-hidden')) continue; // never painted
        for (const node of child.childNodes) {
          if (node.nodeType !== 3 || !node.data.trim() || !shown(child)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const spills = [...range.getClientRects()].some((t) => t.left < r.left - 1.5 || t.right > r.right + 1.5);
          if (spills && !el.closest('.row-head')) add('spills', el, node.data, `${Math.round(r.width)}px box`);
        }
      }
    }
  }
  // A word split over two lines: its box has been squeezed narrower than the word.
  for (const el of new Set(items.filter((i) => i.range && !i.pseudo).map((i) => i.el))) {
    if (el instanceof SVGElement || el.closest('.share-link, .org-command')) continue;
    for (const text of [...el.childNodes].filter((n) => n.nodeType === 3)) {
      for (const word of text.data.matchAll(/[\p{L}\p{N}]+/gu)) {
        const one = document.createRange();
        one.setStart(text, word.index);
        one.setEnd(text, word.index + word[0].length);
        const lines = new Set([...one.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        if (lines.size > 1) add('broken', el, word[0], `${lines.size} lines`);
      }
    }
  }
  // A select cuts off its chosen option without saying so.
  const ruler = document.createElement('canvas').getContext('2d');
  for (const el of document.querySelectorAll('select')) {
    if (!shown(el) || !el.clientWidth) continue;
    const s = getComputedStyle(el);
    ruler.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    const need = ruler.measureText(el.selectedOptions[0]?.text ?? '').width;
    const room = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    // A long character name in the sign-up list ends in an ellipsis, asked for in the styles.
    if (need > room + 1 && !el.matches('.signup select')) add('cut', el, el.selectedOptions[0].text, `${Math.round(need)} in ${Math.round(room)}`);
  }
  // Text from two different places printed over each other. The checklist's save bar floats over its list on
  // purpose, on a background that hides what's under it.
  const boxes = items
    .filter((i) => !i.pseudo && !(i.el instanceof SVGElement) && !i.el.closest('.tour-card, .zone-panel, .heat-glance, .craft-save, .toast'))
    .filter(({ el }) => !tour && !document.querySelector('.zone-panel') && (!sheet || sheet.contains(el)))
    .flatMap((i) => [...(i.range?.getClientRects() ?? [])].map((r) => ({ ...i, r })))
    // Anything scrolled out of its own frame isn't printed.
    .filter(({ el, r }) => {
      const frame = scrolls(el)?.getBoundingClientRect();
      return !frame || (r.left < frame.right && r.right > frame.left && r.top < frame.bottom && r.bottom > frame.top);
    });
  for (let a = 0; a < boxes.length; a++) {
    for (let b = a + 1; b < boxes.length; b++) {
      const [p, q] = [boxes[a], boxes[b]];
      if (p.el === q.el || p.el.closest('.hub-bar, .col-head') || q.el.closest('.hub-bar, .col-head')) continue;
      const w = Math.min(p.r.right, q.r.right) - Math.max(p.r.left, q.r.left);
      // Lines of type overlap a little by their line boxes; half a line is a collision.
      const h = Math.min(p.r.bottom, q.r.bottom) - Math.max(p.r.top, q.r.top);
      if (w > 1.5 && h > Math.min(p.r.height, q.r.height) / 2) add('overlap', p.el, `${p.text} / ${q.text}`, describe(q.el));
    }
  }
  for (const row of document.querySelectorAll('.hub-nav, .signup .segmented, .tool, .avail-switch, .week-chips')) {
    const nav = row.matches('.hub-nav');
    if (nav && row.scrollWidth > row.clientWidth + 1) add("cut", row, row.textContent, "tabs overflow");
    // The hub's pages are links and buttons nested a level down.
    const tops = new Set([...(nav ? row.querySelectorAll('button, a') : row.children)].filter(shown).map((c) => c.offsetTop));
    if (tops.size > 1) add('wrapped', row, row.textContent, `${tops.size} lines`);
  }

  // How tall each thing to tap is, to compare between two runs.
  const taps = {};
  for (const el of document.querySelectorAll('button, a, summary, select, input, textarea')) {
    const r = el.getBoundingClientRect();
    if (!shown(el) || !r.height || el.closest('.visually-hidden')) continue;
    const label = el.getAttribute('aria-label') ?? (el.textContent.trim() || el.getAttribute('placeholder') || el.type);
    const key = `${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''} ${el.id} ${label.slice(0, 40)}`;
    taps[key] = Math.min(taps[key] ?? Infinity, Math.round(r.height * 10) / 10);
  }
  if (innerWidth <= 390) {
    for (const el of [...document.querySelectorAll('.raid-card :is(button, select, input:not([type=checkbox]), summary, a), .people-list .toggle, .people-filter .toggle, .hub-nav :is(button, a), .avail-switch button, .seat-row, .team-row, .roster-pick button, .raid-row')]) {
      const r = el.getBoundingClientRect();
      if (shown(el) && r.height && r.height < 43.95) add('tap', el, el.textContent || el.tagName, `${r.height.toFixed(1)}px tall`);
    }
  }
  return { out, taps };
}

async function measure(page, screen, width) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  const result = await page.evaluate(inPage);
  screens++;
  for (const v of result.out) {
    const key = `${v.kind}|${v.where}|${v.text}|${v.detail}`;
    const seen = found.get(key) ?? { ...v, at: [] };
    seen.at.push(`${screen}@${width}`);
    found.set(key, seen);
  }
  if (width <= 390) taps[`${screen}@${width}`] = result.taps;
}

/** Check this screen at its own width and at each of the others, then put the window back. */
export async function typeCheck(page, screen) {
  const size = page.viewportSize();
  // A narrower window clamps scrolling, so remember where everything was before resizing.
  await page.evaluate(() => {
    window.typeScroll = [document.scrollingElement, ...document.querySelectorAll('body *')]
      .filter((e) => e.scrollTop || e.scrollLeft)
      .map((e) => [e, e.scrollLeft, e.scrollTop]);
  });
  // The screen at rest: a pointer left lying on the grid would be pointing at something at some width.
  await page.mouse.move(0, 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await measure(page, screen, size.width);
  for (const width of WIDTHS.filter((w) => w !== size.width)) {
    await page.setViewportSize({ width, height: size.height });
    await measure(page, screen, width);
  }
  await page.setViewportSize(size);
  await page.emulateMedia({ reducedMotion: null });
  await page.evaluate(async () => {
    for (const [e, left, top] of window.typeScroll) e.scrollTo({ left, top, behavior: 'instant' });
    delete window.typeScroll;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

/**
 * The contrast a reader gets: the element is photographed with its text and without, and the pixels the text
 * changed are compared with what was behind them. The core of the strokes is what counts, not their soft
 * edges, so it's the ratio near the top of them.
 */
export async function renderedContrast(page, locator) {
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
  const photo = async () => (await locator.screenshot({ animations: 'disabled' })).toString('base64');
  // Each run of text styled on its own (a name, the muted words after it) is judged alone: the answer is the
  // hardest one to read, so bright words can't carry dim ones beside them.
  const runs = await locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const out = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].map((r) => [r.left - box.left, r.top - box.top, r.right - box.left, r.bottom - box.top]);
      if (rects.length) out.push(rects);
    }
    // A ::before or ::after mark painted like its element's own text is part of that run. One painted
    // differently is read on its own, so a bright mark can't carry dim words, nor bright words a dim mark.
    const marks = [el, ...el.querySelectorAll('*')].flatMap((e) =>
      ['::before', '::after'].map((which) => [getComputedStyle(e, which), getComputedStyle(e)]).filter(([mark]) => !['none', 'normal', '""'].includes(mark.content)),
    );
    const alike = marks.every(([mark, own]) => mark.color === own.color && mark.opacity === '1');
    return { runs: out, width: box.width, alike };
  });
  const painted = await photo();
  const hide = await page.addStyleTag({
    content: '[data-bare], [data-bare] *, [data-bare]::before, [data-bare]::after, [data-bare] *::before, [data-bare] *::after { color: transparent !important; text-decoration-color: transparent !important; transition: none !important; }',
  });
  await locator.evaluate((el) => (el.dataset.bare = ''));
  const bare = await photo();
  await locator.evaluate((el) => delete el.dataset.bare);
  await hide.evaluate((e) => e.remove());
  return page.evaluate(
    async ([first, second, runs]) => {
      let width = 0;
      const [a, b] = await Promise.all(
        [first, second].map(async (data) => {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          width = image.width;
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        }),
      );
      const lum = (d, i) =>
        [0.2126, 0.7152, 0.0722].reduce((sum, k, j) => {
          const v = d[i + j] / 255;
          return sum + k * (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        }, 0);
      const scale = width / runs.width;
      // Pixels the text changed, by run. A pixel outside every run (a mark painted like its text, an italic's
      // overhang) goes to the run it is nearest: alone, a thin mark's soft edges would be judged as if they
      // were its colour. Where a mark is painted differently from its text, those pixels are judged apart.
      const byRun = [...runs.runs.map(() => []), []];
      const far = ([l, t, r, bottom], x, y) => Math.hypot(Math.max(l - x, 0, x - r), Math.max(t - y, 0, y - bottom));
      const nearest = (x, y) => {
        let [best, least] = [0, Infinity];
        runs.runs.forEach((rects, n) => {
          const d = Math.min(...rects.map((rect) => far(rect, x, y)));
          if (d < least) [best, least] = [n, d];
        });
        return best;
      };

      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) < 12) continue;
        const [x, y] = [((i / 4) % width) / scale, Math.floor(i / 4 / width) / scale];
        let run = runs.runs.findIndex((rects) => rects.some(([l, t, r, bottom]) => x >= l - 1 && x <= r + 1 && y >= t - 1 && y <= bottom + 1));
        if (run < 0) run = runs.alike && runs.runs.length ? nearest(x, y) : runs.runs.length;
        const [hi, lo] = [lum(a, i), lum(b, i)].sort((p, q) => q - p);
        byRun[run].push((hi + 0.05) / (lo + 0.05));
      }
      const tops = byRun
        .filter((ratios) => ratios.length >= 12)
        .map((ratios) => ratios.sort((p, q) => p - q)[Math.floor(ratios.length * 0.95)]);
      return tops.length ? Math.min(...tops) : 0;
    },
    [painted, bare, runs],
  );
}

export function typeReport(run) {
  const all = [...found.values()];
  const counts = {};
  for (const v of all) {
    const c = (counts[v.kind] ??= { findings: 0, occurrences: 0 });
    c.findings++;
    c.occurrences += v.at.length;
  }
  if (process.env.TYPE_REPORT) {
    appendFileSync(process.env.TYPE_REPORT, `${JSON.stringify({ run, screens, violations: all, taps })}\n`);
    console.log(`type: ${screens} screen checks, ${all.length} findings ${JSON.stringify(counts)} (${process.env.TYPE_REPORT})`);
    return;
  }
  const lines = all.map((v) => `${v.kind} ${v.where} "${v.text}" ${v.detail} (${v.at[0]})`);
  assert.equal(all.length, 0, `type check:\n${lines.join('\n')}`);
  console.log(`type: ${screens} screen checks, nothing to report`);
}
