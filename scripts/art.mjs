// Renders the link-preview image (public/og.png, 1200×630) and the home-screen icon
// (public/apple-touch-icon.png, 180×180) in Chrome, from the same fonts and glow as the app.
// Run after changing either: node scripts/art.mjs (CHROME=/path/to/chrome if it isn't /usr/bin/google-chrome).

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const font = (p) => `file://${root}node_modules/${p}`;
const CHROME =
  process.env.CHROME ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : '/usr/bin/google-chrome');

// The glow ramp from src/app/glow.ts, and a week of evenings with Thursday at nine the warmest.
const STOPS = [
  [0, [23, 19, 29]], [0.12, [44, 26, 29]], [0.3, [92, 42, 27]], [0.5, [156, 75, 28]],
  [0.7, [218, 123, 42]], [0.88, [255, 168, 76]], [1, [255, 194, 122]],
];
function glow(level) {
  for (let i = 1; i < STOPS.length; i++) {
    const [a, ca] = STOPS[i - 1];
    const [b, cb] = STOPS[i];
    if (level <= b) {
      const k = (level - a) / (b - a);
      return `rgb(${ca.map((v, j) => Math.round(v + (cb[j] - v) * k)).join(' ')})`;
    }
  }
  return 'rgb(255 194 122)';
}
const NIGHTS = [
  [0.25, 0.45, 0.25],
  [0.55, 0.82, 0.48],
  [0.42, 0.65, 0.35],
  [0.72, 1.0, 0.68],
  [0.22, 0.38, 0.32],
  [0.28, 0.42, 0.26],
  [0.35, 0.52, 0.22],
];
const panes = NIGHTS[0]
  .map((_, row) =>
    NIGHTS.map((night) => {
      const level = night[row];
      const bg = level === 1 ? '#ffe1b0' : glow(level);
      const shadow = `0 0 ${Math.round(level * 20)}px rgba(255,150,60,${(level * level * 0.48).toFixed(2)})`;
      return `<i style="background:${bg};box-shadow:${shadow}"></i>`;
    }).join(''),
  )
  .join('');

const og = `<!doctype html><html><head><style>
@font-face { font-family: Fraunces; src: url('${font('@fontsource-variable/fraunces/files/fraunces-latin-full-normal.woff2')}') format('woff2'); font-weight: 100 900; }
@font-face { font-family: Plex; src: url('${font('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2')}') format('woff2'); font-weight: 400; }
@font-face { font-family: Plex; src: url('${font('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2')}') format('woff2'); font-weight: 500; }
* { box-sizing: border-box; margin: 0; }
body { width: 1200px; height: 630px; background: #07060b; color: #e9e2d6; font-family: Fraunces; overflow: hidden; position: relative; }
body::before { content: ''; position: absolute; inset: -240px -200px auto auto; width: 920px; height: 780px;
  background: radial-gradient(closest-side, rgba(255,179,92,0.14), transparent); }
.text { position: absolute; left: 76px; top: 82px; width: 575px; }
.mark { display: flex; align-items: center; gap: 16px; font-size: 40px; font-variation-settings: 'SOFT' 100, 'WONK' 1, 'opsz' 72; }
.mark svg { width: 34px; height: 34px; }
h1 { margin-top: 66px; font-size: 72px; line-height: 1.03; font-weight: 300; letter-spacing: -0.02em;
  font-variation-settings: 'SOFT' 100, 'WONK' 1, 'opsz' 144; }
.sub { margin-top: 32px; font-family: Plex; font-size: 20px; color: #988fa3; letter-spacing: 0.02em; }
.url { margin-top: 16px; font-family: Plex; font-size: 18px; color: #6f667a; letter-spacing: 0.04em; }
.preview { position: absolute; right: 76px; top: 96px; width: 428px; display: flex; flex-direction: column; gap: 20px; }
.card { background: #121019; border: 1px solid rgba(233,226,214,0.14); border-radius: 12px; padding: 22px 24px;
  box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.raid-title { font-size: 26px; font-weight: 400; letter-spacing: -0.01em; color: #e9e2d6;
  font-variation-settings: 'SOFT' 80, 'WONK' 1, 'opsz' 36; }
.pill { font-family: Plex; font-size: 14px; font-weight: 500; padding: 5px 11px; border-radius: 999px;
  background: rgba(255,179,92,0.14); border: 1px solid rgba(255,179,92,0.48); color: #ffd9a6; letter-spacing: 0.02em; }
.meta { margin-top: 6px; font-family: Plex; font-size: 14px; color: #988fa3; }
.roles { margin-top: 18px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.role { background: #1a1622; border: 1px solid rgba(233,226,214,0.08); border-radius: 8px; padding: 12px 13px; }
.role-name { font-family: Plex; font-size: 12px; color: #988fa3; letter-spacing: 0.08em; text-transform: uppercase; }
.role-count { margin-top: 4px; font-family: Plex; font-size: 22px; font-weight: 500; color: #e9e2d6; }
.bar { margin-top: 10px; height: 4px; border-radius: 999px; background: rgba(233,226,214,0.08); overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: 999px; }
.bar-tank i { width: 100%; background: #8bb8ff; }
.bar-heal i { width: 100%; background: #74d99f; }
.bar-dps i { width: 100%; background: #ffb35c; }
.avail-head { display: flex; align-items: center; justify-content: space-between; font-family: Plex; font-size: 13px; color: #988fa3; letter-spacing: 0.06em; text-transform: uppercase; }
.days { margin-top: 14px; display: grid; grid-template-columns: repeat(7, 1fr); gap: 8px;
  font-family: Plex; font-size: 13px; color: #7f768a; text-align: center; }
.grid { margin-top: 8px; display: grid; grid-template-columns: repeat(7, 1fr); gap: 8px; }
.grid i { display: block; height: 28px; border-radius: 5px; }
</style></head><body>
<div class="text">
  <div class="mark"><svg viewBox="0 0 20 20"><rect x="2" y="2" width="7" height="7" rx="1" fill="#262030"/><rect x="11" y="2" width="7" height="7" rx="1" fill="#ffb35c"/><rect x="2" y="11" width="7" height="7" rx="1" fill="#ffb35c"/><rect x="11" y="11" width="7" height="7" rx="1" fill="#8a5a2b"/></svg>muster</div>
  <h1>Raids, rosters,<br>and availability.</h1>
  <p class="sub">sign-ups · teams · raid times · discord</p>
  <p class="url">muster.fayelore.com</p>
</div>
<div class="preview">
  <div class="card">
    <div class="card-head">
      <div class="raid-title">Raid night</div>
      <div class="pill">10/10 seated</div>
    </div>
    <div class="meta">Thu 8–11pm · server time</div>
    <div class="roles">
      <div class="role">
        <div class="role-name">tanks</div>
        <div class="role-count">2/2</div>
        <div class="bar bar-tank"><i></i></div>
      </div>
      <div class="role">
        <div class="role-name">healers</div>
        <div class="role-count">3/3</div>
        <div class="bar bar-heal"><i></i></div>
      </div>
      <div class="role">
        <div class="role-name">dps</div>
        <div class="role-count">5/5</div>
        <div class="bar bar-dps"><i></i></div>
      </div>
    </div>
  </div>
  <div class="card">
    <div class="avail-head"><span>availability</span><span>guild chart</span></div>
    <div class="days"><span>m</span><span>t</span><span>w</span><span>t</span><span>f</span><span>s</span><span>s</span></div>
    <div class="grid">${panes}</div>
  </div>
</div>
</body></html>`;

const icon = `<!doctype html><html><head><style>
* { margin: 0; } body { width: 180px; height: 180px; background: #07060b; display: grid; place-items: center; }
svg { width: 124px; height: 124px; }
</style></head><body><svg viewBox="0 0 20 20">
<rect x="2" y="2" width="7.2" height="7.2" rx="1.2" fill="#262030"/><rect x="10.8" y="2" width="7.2" height="7.2" rx="1.2" fill="#ffb35c"/>
<rect x="2" y="10.8" width="7.2" height="7.2" rx="1.2" fill="#ffb35c"/><rect x="10.8" y="10.8" width="7.2" height="7.2" rx="1.2" fill="#8a5a2b"/>
</svg></body></html>`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--allow-file-access-from-files'] });
try {
  // From files, not setContent: a page from about:blank may not load fonts from disk.
  const dir = mkdtempSync(join(tmpdir(), 'muster-art-'));
  writeFileSync(join(dir, 'og.html'), og);
  writeFileSync(join(dir, 'icon.html'), icon);
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.goto(`file://${join(dir, 'og.html')}`);
  await page.evaluate(() => document.fonts.ready);
  const families = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family));
  if (!families.includes('Fraunces') || !families.includes('Plex')) throw new Error(`fonts not loaded: ${families}`);
  await page.screenshot({ path: `${root}public/og.png` });
  await page.setViewportSize({ width: 180, height: 180 });
  await page.goto(`file://${join(dir, 'icon.html')}`);
  await page.screenshot({ path: `${root}public/apple-touch-icon.png` });
  rmSync(dir, { recursive: true, force: true });
} finally {
  await browser.close();
}
console.log('wrote public/og.png and public/apple-touch-icon.png');
