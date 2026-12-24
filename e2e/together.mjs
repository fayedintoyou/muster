// Runs the named e2e files at the same time, each as its own process, so the suite takes as long as the slowest
// rather than all of them: `node e2e/together.mjs bot.mjs craft.mjs logs.mjs`. Each one's output is shown as it ends, and the
// rest are stopped at the first failure. bot.mjs already starts its parts at once; craft.mjs's and logs.mjs's two Workers add little
// beside them.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { takeTurn } from '../scripts/turn.mjs';

await takeTurn();

const started = Date.now();
const files = process.argv.slice(2);
// An explicit BASE shares state. Keep both browser journeys in one process in that case.
if (process.env.BASE && files.includes('board') && files.includes('guild')) {
  files.splice(files.indexOf('guild'), 1);
  files[files.indexOf('board')] = 'run.mjs';
}
const children = files.map((file) => {
  const suite = file === 'board' || file === 'guild';
  const script = suite ? 'run.mjs' : file;
  const child = spawn(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...(suite ? [file] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
  const mine = { file, child, out: '', started: Date.now() };
  child.stdout.on('data', (d) => (mine.out += d));
  child.stderr.on('data', (d) => (mine.out += d));
  mine.done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ ...mine, code: signal ? 1 : code })));
  return mine;
});
const stopAll = () => children.forEach((c) => c.child.exitCode === null && c.child.signalCode === null && ((c.stopped = true), c.child.kill('SIGTERM')));
process.on('SIGINT', () => (stopAll(), process.exit(130)));
process.on('SIGTERM', () => (stopAll(), process.exit(143)));
let failed = false;
await Promise.all(
  children.map(async (c) => {
    const r = await c.done;
    if (r.code !== 0 && !c.stopped) {
      failed = true;
      stopAll();
    }
    console.log(`\n===== ${r.file}: ${r.code === 0 ? 'passed' : c.stopped ? 'stopped, another failed' : 'FAILED'} in ${((Date.now() - r.started) / 1000).toFixed(1)}s =====\n${r.out.trimEnd()}`);
  }),
);
console.log(`\n${((Date.now() - started) / 1000).toFixed(1)}s  ${files.join(' and ')}, at once`);
process.exit(failed ? 1 : 0);
