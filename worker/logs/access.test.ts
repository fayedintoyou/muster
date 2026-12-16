import { expect, it } from 'vitest';
import { allowed, hubLogs } from './access';

const env = { LOGS_HUBS: 'abcdefgh:123,ijklmnop:456', LOGS_GUILDS: '456:bbbbbbbbbbbb,123:aaaaaaaaaaaa' };

it('only links the configured hub and follows guild key rotation', () => {
  expect(hubLogs(env, 'abcdefgh')).toBe('/logs/123/aaaaaaaaaaaa');
  const rotated = { ...env, LOGS_GUILDS: '123:cccccccccccc' };
  expect(hubLogs(rotated, 'abcdefgh')).toBe('/logs/123/cccccccccccc');
  expect(allowed(rotated, '123', 'aaaaaaaaaaaa')).toBeUndefined();
  expect(allowed(rotated, '123', 'cccccccccccc')).toBe(123);
  expect(hubLogs(rotated, 'ijklmnop')).toBeUndefined();
});

it('omits unconfigured, ambiguous or malformed links', () => {
  expect(hubLogs(env, 'abcd')).toBeUndefined();
  expect(hubLogs({}, 'abcdefgh')).toBeUndefined();
  expect(hubLogs({ ...env, LOGS_HUBS: 'abcdefgh:123,abcdefgh:456' }, 'abcdefgh')).toBeUndefined();
  expect(hubLogs({ ...env, LOGS_GUILDS: '123:../bad' }, 'abcdefgh')).toBeUndefined();
});
