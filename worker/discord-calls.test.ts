import { readFileSync, readdirSync } from 'node:fs';
import { sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// The Worker's own source, in every folder under worker/, is read as text. A raw call to Discord, anywhere but the one module that owns them,
// is a call that isn't counted on the run's meter and isn't checked against the connection after it waits.
const RAW = /\bdiscord\.(post|edit|remove|dm|pin|emojis)\(|(?<![.\w])fetch\(|\b(globalThis|self)\.fetch\(/;
const OWNER = 'discord-api.ts';
/** The few places that may, each by path under worker/ and the line's text, with the reason. */
const ALLOWED: [file: string, line: string, why: string][] = [
  ['discord.ts', 'fetch(new URL(', "signing in with the person's own Discord account, not the bot"],
  ['logs/wcl.ts', 'return await fetch(url,', 'the one door to Warcraft Logs: metered by fetches and by its hour’s points, and only the logs object’s alarm opens it'],
  ['index.ts', 'async fetch(', "the Worker's own entry point, not a call out"],
  ['poll-object.ts', 'discord.emojis(this.env)', 'answering a button press: one fetch of the emojis, in the press’s own invocation'],
];

describe('the Worker reaches Discord only through discord-api.ts', () => {
  it('has no raw call elsewhere', () => {
    const found: string[] = [];
    const files = (readdirSync(__dirname, { recursive: true }) as string[]).map((f) => f.split(sep).join('/'));
    for (const file of files.filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts') && !f.endsWith('.test.ts') && f !== OWNER)) {
      readFileSync(`${__dirname}/${file}`, 'utf8').split('\n').forEach((line, i) => {
        const text = line.trim();
        if (/^(\/\/|\/?\*)/.test(text) || !RAW.test(text) || ALLOWED.some(([f, l]) => f === file && text.includes(l))) return;
        found.push(`worker/${file}:${i + 1}: ${text}`);
      });
    }
    // The alarm writes to Discord through `calls` (a `Calls` from `Wire.under`, in discord-api.ts): it counts each
    // call on the run's meter and, once Discord has answered, asks the guard you name before anything else happens.
    expect(found, 'use calls.post/edit/remove/pin/dm with a guard, or add the line to ALLOWED with the reason').toEqual([]);
  });
});
