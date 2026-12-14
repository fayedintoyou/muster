import { describe, expect, it } from 'vitest';
import { COMMAND, COMMAND_LIMIT } from './commands';

// Discord counts a command's name, description and, for every option, subcommand and choice, its name, description
// and value, together, and refuses the command over 8,000. Only the real Discord would say so otherwise, and only
// when someone registers it.
function size(node: unknown): number {
  if (typeof node === 'string') return node.length;
  if (Array.isArray(node)) return node.reduce((n: number, x) => n + size(x), 0);
  if (!node || typeof node !== 'object') return 0;
  return Object.entries(node).reduce((n, [key, value]) => n + (['name', 'description', 'value'].includes(key) || typeof value === 'object' ? size(value) : 0), 0);
}

describe('/craft', () => {
  it('stays within the length Discord allows one command', () => {
    expect(size(COMMAND)).toBeLessThanOrEqual(COMMAND_LIMIT);
  });
});
