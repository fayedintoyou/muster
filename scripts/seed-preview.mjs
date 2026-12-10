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

const { id, admin } = await seedGuild(base);
console.log(`member:    ${base}/e/${id}`);
console.log(`organizer: ${base}/e/${id}#admin=${admin}`);
