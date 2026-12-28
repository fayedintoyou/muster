// Once, and again after changing the commands: registers `/muster` with Discord and points the app's
// interactions at the Worker. Needs the bot's token in DISCORD_BOT_TOKEN, piped in without showing it:
//
//   DISCORD_BOT_TOKEN="$(security find-generic-password -a "$USER" -s DISCORD_BOT_TOKEN -w)" node scripts/discord-setup.mjs
//
// It prints the app's public key, which the Worker needs as DISCORD_PUBLIC_KEY (it isn't secret). Set
// that before pointing interactions at the Worker: Discord checks the address answers a signed PING first.

const token = process.env.DISCORD_BOT_TOKEN;
const endpoint = process.env.INTERACTIONS_URL ?? 'https://muster.fayelore.com/discord/interactions';
if (!token) {
  console.error('Set DISCORD_BOT_TOKEN first.');
  process.exit(1);
}

async function discord(method, path, body) {
  const response = await fetch(`https://discord.com/api/v10/${path}`, {
    method,
    headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

// Who may run /muster: people who can manage events, unless a server changes it under Server Settings →
// Integrations → muster. Buttons on the posts are for everyone.
const MANAGE_EVENTS = String(1n << 33n);

const app = await discord('GET', 'applications/@me');
console.log(`app ${app.name} (${app.id})`);
console.log(`DISCORD_PUBLIC_KEY=${app.verify_key}`);

// `--craft <server id>`: adds `/craft` to that one server (a POST to that server's own commands, which leaves its
// other commands and the global list alone), then stops. Nothing else registers `/craft`, so until this is run no
// server shows it. The server talks to the live Worker, since the app's interactions address is production's.
const craftAt = process.argv.indexOf('--craft');
if (craftAt !== -1) {
  const server = process.argv[craftAt + 1] ?? '';
  if (!/^\d{5,25}$/.test(server)) {
    console.error('Give the server’s id: --craft <server id>.');
    process.exit(1);
  }
  const { COMMAND } = await import('../worker/crafting/commands.ts');
  await discord('POST', `applications/${app.id}/guilds/${server}/commands`, COMMAND);
  console.log(`registered /craft in server ${server}`);
  process.exit(0);
}

const who = {
  name: 'who',
  description: 'See which teams someone is on (only you see the answer)',
  contexts: [0],
  options: [
    { type: 3, name: 'name', description: 'A character’s name, main or alt (leave both empty for yourself)', max_length: 32 },
    { type: 6, name: 'member', description: 'Or a server member' },
  ],
};

// `--who`: adds or updates only `/who` (a POST, which leaves the other commands alone), then stops.
if (process.argv.includes('--who')) {
  await discord('POST', `applications/${app.id}/commands`, who);
  console.log('registered /who');
  process.exit(0);
}

const raider = { name: 'raider', description: 'Private raid signups, characters, availability and teams', contexts: [0] };
const help = { name: 'raider-help', description: 'Getting started, first raid signup and raider commands', contexts: [0] };
const postMenu = {
  name: 'raider-menu',
  description: 'Post a permanent Raider menu button in this connected channel',
  default_member_permissions: MANAGE_EVENTS,
  contexts: [0],
};
if (process.argv.includes('--raider-only')) {
  await discord('POST', `applications/${app.id}/commands`, raider);
  await discord('POST', `applications/${app.id}/commands`, help);
  await discord('POST', `applications/${app.id}/commands`, postMenu);
  console.log('registered /raider, /raider-help and /raider-menu');
  process.exit(0);
}

await discord('PUT', `applications/${app.id}/commands`, [
  raider,
  help,
  postMenu,
  who,
  {
    name: 'muster',
    description: 'Raid posts from muster',
    default_member_permissions: MANAGE_EVENTS,
    contexts: [0],
    options: [
      {
        type: 1,
        name: 'connect',
        description: 'Connect your guild’s availability chart to this channel',
        options: [{ type: 3, name: 'code', description: 'The code from your chart’s guild tab', required: true }],
      },
      {
        type: 1,
        name: 'event',
        description: 'Make a raid event (one-off or weekly) with its own sign-up post',
        options: [
          { type: 3, name: 'name', description: 'Such as “Murky — Barrow Deeps” or “Guild — Hyjal Summit”', required: true, max_length: 40 },
          { type: 3, name: 'date', description: 'Server time: “fri”, “tomorrow”, “Dec 12” or “2026-12-12”', required: true },
          { type: 3, name: 'time', description: 'Server time: “8pm” or “20:00” (or add a zone like “9pm ET”)', required: true },
          {
            type: 4,
            name: 'length',
            description: 'How long it runs (the chart’s raid length if left out)',
            choices: [
              ['1 hour', 60],
              ['1½ hours', 90],
              ['2 hours', 120],
              ['2½ hours', 150],
              ['3 hours', 180],
              ['4 hours', 240],
            ].map(([name, value]) => ({ name, value })),
          },
          {
            type: 4,
            name: 'size',
            description: 'How many it holds (the chart’s raid size if left out)',
            choices: [
              { name: '10', value: 10 },
              { name: '20', value: 20 },
              { name: '40', value: 40 },
              { name: 'any number', value: 0 },
            ],
          },
          {
            type: 3,
            name: 'repeat',
            description: 'One-off or every week (defaults to once)',
            choices: [
              { name: 'once', value: 'once' },
              { name: 'every week', value: 'weekly' },
            ],
          },
          { type: 3, name: 'team', description: 'Team name(s), e.g. “Murky” or “Murky, Terky”' },
          { type: 3, name: 'note', description: 'Anything to bring or know', max_length: 200 },
        ],
      },
    ],
  },
  {
    name: 'away',
    description: 'Say which nights you’re away',
    contexts: [0],
    options: [
      { type: 3, name: 'first', description: 'First night away: “fri”, “tomorrow”, “Dec 22” or “2026-12-22”', required: true },
      { type: 3, name: 'last', description: 'Last night away, if more than one (the first night if left out)' },
      { type: 3, name: 'note', description: 'A short reason, for the officers', max_length: 60 },
    ],
  },
]);
console.log('registered /raider, /raider-help, /raider-menu, /muster connect, /muster event, /away and /who');

if (process.argv.includes('--endpoint')) {
  await discord('PATCH', 'applications/@me', { interactions_endpoint_url: endpoint });
  console.log(`interactions go to ${endpoint}`);
}

if (process.argv.includes('--emojis')) {
  const { chromium } = await import('playwright-core');
  const CHROME =
    process.env.CHROME ??
    (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : '/usr/bin/google-chrome');
  // Same line icons and colours as src/app/icons.tsx and src/app/ClassPicker.tsx.
  const ICONS = [
    ['tank', '#8ab4f8', 'M8 1.8 13.2 3.6V8c0 3-2.3 5.1-5.2 6.2C5.1 13.1 2.8 11 2.8 8V3.6Z'],
    ['healer', '#6ee7b7', 'M6.4 2.5h3.2v3.9h3.9v3.2H9.6v3.9H6.4V9.6H2.5V6.4h3.9Z'],
    ['dps', '#f2c46d', 'M8 3.2a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 1 0 0-9.6ZM8 1.5v3.2M8 11.3v3.2M1.5 8h3.2M11.3 8h3.2'],
    ['warrior', '#c69b6d', 'M3 3l10 10M13 3 3 13M2.5 10.5l3 3M10.5 2.5l3 3M13.5 10.5l-3 3M5.5 2.5l-3 3'],
    ['paladin', '#f48cba', 'M2.8 13.2 8.6 7.4M7.6 3.2l5.2 5.2-2.1 2.1-5.2-5.2Z'],
    ['hunter', '#aad372', 'M4.5 2c5.6 1.6 5.6 10.4 0 12M4.5 2v12M2 8h11.5M11 5.8 13.5 8 11 10.2'],
    ['rogue', '#fff468', 'M8 1.5 9.6 9.2H6.4ZM4.8 9.8h6.4M8 10v4.5'],
    ['priest', '#ffffff', 'M8 5.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 1 0 0-5.2ZM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4'],
    ['shaman', '#2f8ff0', 'M9.2 1.5 4 9h4l-1.2 5.5L12 7H8Z'],
    ['mage', '#3fc7eb', 'M8 1.5v13M2.4 4.8l11.2 6.4M13.6 4.8 2.4 11.2M6.4 2.6 8 4.2l1.6-1.6M6.4 13.4 8 11.8l1.6 1.6'],
    ['warlock', '#8788ee', 'M8 14.5c-2.8 0-4.5-1.9-4.5-4.4 0-3 2.4-4.6 3-8.1 2 1.5 2.5 3 2.3 4.5 1-.5 1.7-1.5 1.8-2.5 1.6 1.8 1.9 4 1.9 6.1 0 2.5-1.7 4.4-4.5 4.4Z'],
    ['druid', '#ff7c0a', 'M3 13c0-7 4-10.5 10.5-10.5C13.5 9 10 13 3 13ZM3 13l7-7'],
  ];
  const existing = new Set(((await discord('GET', `applications/${app.id}/emojis`))?.items ?? []).map((e) => e.name));
  const missing = ICONS.filter(([k]) => !existing.has(`muster_${k}`));
  if (!missing.length) {
    console.log('all 12 application emojis already uploaded');
  } else {
    const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage({ viewport: { width: 128, height: 128 } });
      for (const [key, color, d] of missing) {
        const html = `<!doctype html><html><body style="margin:0;width:128px;height:128px;background:transparent;display:grid;place-items:center;">
          <svg width="120" height="120" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <circle cx="12" cy="12" r="11" fill="#17131d" stroke="${color}" stroke-opacity="0.45" stroke-width="1.2"/>
            <g transform="translate(4 4)" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="${d}"/>
            </g>
          </svg></body></html>`;
        await page.setContent(html);
        const png = await page.screenshot({ omitBackground: true });
        await discord('POST', `applications/${app.id}/emojis`, {
          name: `muster_${key}`,
          image: `data:image/png;base64,${png.toString('base64')}`,
        });
        console.log(`uploaded emoji muster_${key}`);
      }
    } finally {
      await browser.close();
    }
  }
}
