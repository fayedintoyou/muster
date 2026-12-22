// Puts the e2e run's made-up guild (e2e/guild.mjs) on a preview, so there's something to look at, and
// prints its two links. Each run makes a new hub. Never the live site.
//
//   node scripts/seed-preview.mjs [https://muster-preview.fayelore.workers.dev | http://127.0.0.1:8787]

import { seedGuild } from '../e2e/guild.mjs';

const base = new URL(process.argv[2] ?? 'https://muster-preview.fayelore.workers.dev').origin;
const host = new URL(base).hostname;
if (!host.startsWith('muster-preview.') && host !== '127.0.0.1' && host !== 'localhost') {
  console.error(`${host} isn’t a preview or this machine: not seeding it.`);
  process.exit(1);
}

const { id, admin, ids, teams } = await seedGuild(base);
const send = async (method, path, body) => {
  const res = await fetch(`${base}/api/polls/${id}${path}`, { method, headers: { 'content-type': 'application/json', 'x-admin-token': admin }, body: JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${out.error}`);
  return out;
};
// A team of 20 divided into two groups, each with its own night; a 10 that isn't divided; and Onyxia for everyone.
const ten = { size: 10, makeup: { tank: 2, healer: 3 }, closed: false };
let state = await send('POST', '/teams', { name: 'Vigil', members: [], size: 20, makeup: { tank: 2, healer: 5 }, closed: false });
const hyjal = state.teams.find((t) => t.name === 'Vigil').id;
await send('PUT', `/teams/${teams.wick}`, { name: 'Wick', parent: hyjal, ...ten });
await send('PUT', `/teams/${teams.ember}`, { name: 'Ember', parent: hyjal, ...ten });
// A night `days` from now at an hour of the evening in the hub's zone, as an instant.
const night = (weekday, hour) => {
  for (let i = 1; i < 9; i++) {
    const at = new Date(Date.now() + i * 86_400_000);
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', timeZoneName: 'longOffset', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
    if (parts.weekday === weekday) return Date.parse(`${parts.year}-${parts.month}-${parts.day}T${hour}:00:00${parts.timeZoneName.slice(3)}`);
  }
};
const weekly = (name, team, at, minutes, size, makeup) => send('POST', '/events', { name, at, minutes, size, makeup, teams: team ? [team] : [], repeat: 'weekly', skips: [], note: '' });
await weekly('Barrow Deeps', teams.wick, night('Thu', 21), 120, 10, ten.makeup);
await weekly('Hyjal Summit', hyjal, night('Sun', 20), 180, 20, { tank: 2, healer: 5 });
state = await send('POST', '/teams', { name: 'Late Watch', members: ['Umber Hollow', 'Kestrel', 'Quillon', 'Rowan Underbough', 'Maple Fern', 'Nettle Crow'].map((n) => ids[n]), ...ten });
await weekly('Barrow Deeps', state.teams.find((t) => t.name === 'Late Watch').id, night('Tue', 22), 120, 10, ten.makeup);
await weekly('Onyxia’s Lair', null, night('Mon', 21), 60, 40, { tank: 4, healer: 10 });
// Someone who tanks for the 10 and hits things in the 20.
state = await send('PUT', `/people/${ids.Corvane}`, { specs: ['protection', 'retribution'] });
await send('PUT', `/teams/${hyjal}`, { specOnly: true, specChanges: { [ids.Corvane]: 'retribution' } });
console.log(`member:    ${base}/e/${id}`);
console.log(`organizer: ${base}/e/${id}#admin=${admin}`);
