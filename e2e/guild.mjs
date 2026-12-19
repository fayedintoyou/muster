// A made-up guild, built through the public API: the e2e run uses it for its guild-sized screens, and
// scripts/seed-preview.mjs puts it on the preview Worker. Every name is invented.
//
// 29 people, two teams and three raids:
//   Sunken Vault   a full 10 in three days, with two groups arranged, one person benched by hand, two
//                  standing by, notes under maybe and out, and some still levelling.
//   Barrow Run     a 10 that is short of seats in five days, with one person away.
//   Ember Hall     a weekly team raid.

const NIGHT_ZONE = 'America/New_York';

/** Weekly marks from `from` to `to` (minutes after midnight) on each of `days`. */
const marked = (days, from, to, mark) =>
  Object.fromEntries(days.flatMap((d) => Array.from({ length: (to - from) / 30 }, (_, i) => [`w${d}/${from + i * 30}`, mark])));

const WEEK = [0, 1, 2, 3, 4, 5, 6];

// People who sign up have evenings of their own, each a little different, so best times has windows that
// some can only make part of.
const evenings = (i) =>
  marked(WEEK.filter((d) => (i + d) % 5 !== 0), 1110 + (i % 4) * 30, 1350 + (i % 3) * 30, 2);

/** The date `days` from now in New York, and 7:30pm there on it. */
function nightIn(days) {
  const night = new Intl.DateTimeFormat('en-CA', { timeZone: NIGHT_ZONE }).format(Date.now() + days * 86_400_000);
  const noonish = Date.parse(`${night}T19:30:00Z`);
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: NIGHT_ZONE, hour: 'numeric', hourCycle: 'h23' }).format(noonish));
  return { night, at: noonish + (19 - hour) * 3_600_000 };
}

// Who's coming to the full 10, in the order they answer: name, class, spec, how they're added, what they say.
const COMING = [
  ['Bramble Oakhart', 'warrior', 'protection'],
  ['Corvane', 'paladin', 'protection'],
  ['Isolde Marsh', 'priest', 'holy'],
  ['Thistlewick', 'shaman', 'restoration'],
  ['Dunmara Vale', 'hunter', 'marksmanship', { levelling: true }],
  ['Fenwick', 'mage', 'frost'],
  ['Garrow Ashdown', 'rogue', 'combat', {}, { status: 'late', late: 15 }],
  ['Hollis Brightwater', 'warlock', 'destruction'],
  ['Juniper', 'priest', 'holy', {}, { specs: ['shadow'] }],
  ['Kestrel', 'shaman', 'enhancement'],
  ['Lumen Reed', 'mage', 'fire', { levelling: true }],
  ['Mossback', 'warrior', 'fury'],
];
const MAYBE = [
  ['Nettle Crow', 'druid', 'balance', {}, { status: 'tentative', note: 'might be home late from work' }],
  ['Peregrin', 'hunter', 'survival', {}, { status: 'tentative' }],
];
const OUT = [
  ['Quillon', 'rogue', 'subtlety', {}, { status: 'out', note: 'visiting family all weekend' }],
  ['Rowan Underbough', 'mage', 'arcane', {}, { status: 'out', note: 'closing shift until midnight, sorry' }],
  ['Sable Thorn', 'warrior', 'arms', {}, { status: 'out', note: 'computer is in the shop, back next week' }],
  ['Umber Hollow', 'druid', 'feral tank', { levelling: true }, { status: 'out', note: 'exam first thing the next morning' }],
];
// Not answered, with what their weekly times say (2 free, 1 if needed, nothing busy).
const OTHERS = [
  ['Vesper', 'priest', 'discipline', 2],
  ['Wren Holloway', 'druid', 'restoration', 2],
  ['Yarrow Pike', 'hunter', 'marksmanship', 2],
  ['Zephyr Dunn', 'rogue', 'assassination', 2],
  ['Alder Quill', 'paladin', 'holy', 2],
  ['Cinder Voss', 'warlock', 'affliction', 1],
  ['Maple Fern', 'shaman', 'elemental', 1],
  ['Tansy Brook', 'mage', 'frost', 1],
  ['Elowen Thatch', 'priest', 'shadow'],
  // Two specs, so the team form has someone who can change column.
  ['Larkspur', 'warrior', ['fury', 'protection']],
  ['Sorrel Windmere', 'paladin', 'retribution'],
];

/** Benched by hand from the full 10, so one of the two standing by takes the seat. */
export const BENCHED = 'Kestrel';

const PARTIES = [
  ['Corvane', 'Thistlewick', 'Isolde Marsh', 'Juniper', 'Lumen Reed'],
  ['Bramble Oakhart', 'Dunmara Vale', 'Fenwick', 'Garrow Ashdown', 'Hollis Brightwater'],
];

export async function seedGuild(base) {
  const asJson = { 'content-type': 'application/json' };
  const send = async (method, path, body, headers = asJson) => {
    // The preview Worker, like any host, can drop one request in a long run: say which one failed.
    const res = await fetch(`${base}/api/polls${path}`, { method, headers, body: JSON.stringify(body) });
    const out = await res.json();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${out.error}`);
    return out;
  };

  const hub = await send('POST', '', {
    title: 'Lantern Company', notes: '', mode: 'weekly', days: ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6'], start: 0, end: 0, slot: 30,
    tz: NIGHT_ZONE, realm: 'America/Chicago', roles: ['tank', 'healer', 'dps'],
    classes: ['warrior', 'paladin', 'hunter', 'rogue', 'priest', 'shaman', 'mage', 'warlock', 'druid'],
  });
  const asOrganizer = { ...asJson, 'x-admin-token': hub.admin };

  const ids = {};
  const tokens = {};
  let mine;
  const add = async (name, cls, spec, { marks, levelling } = {}) => {
    const made = await send('POST', `/${hub.id}/people`, {
      name, cls, specs: [spec].flat(), level60: !levelling, ...(marks ? { marks } : {}),
    });
    ids[name] = made.person.id;
    tokens[name] = made.token;
    mine ??= { personId: made.person.id, token: made.token, admin: hub.admin };
  };
  for (const [i, [name, cls, spec, extra]] of [...COMING, ...MAYBE, ...OUT].entries()) {
    await add(name, cls, spec, { ...extra, marks: evenings(i) });
  }
  for (const [name, cls, spec, mark] of OTHERS) await add(name, cls, spec, { marks: mark && marked(WEEK, 1080, 1410, mark) });

  const team = async (name, members) => {
    const state = await send(
      'POST',
      `/${hub.id}/teams`,
      { name, members: members.map((m) => ids[m]), size: 10, makeup: { tank: 2, healer: 3 }, closed: false },
      asOrganizer,
    );
    return state.teams.find((t) => t.name === name).id;
  };
  const wick = await team('Wick', ['Bramble Oakhart', 'Corvane', 'Isolde Marsh', 'Thistlewick', 'Fenwick', 'Juniper']);
  const ember = await team('Ember', ['Mossback', 'Alder Quill', 'Wren Holloway', 'Vesper', 'Yarrow Pike', 'Cinder Voss', 'Tansy Brook']);

  // Regular recruiting is independent of Thursday's attendance.
  await send('PUT', `/${hub.id}/teams/${ember}/recruit`, {
    status: 'recruiting', roles: ['tank'], note: 'Looking for a regular off-tank.', contact: ids['Alder Quill'],
  }, asOrganizer);

  const event = async (body) => {
    const state = await send(
      'POST',
      `/${hub.id}/events`,
      { teams: [], note: '', ...body },
      asOrganizer,
    );
    return state.events.find((e) => e.name === body.name).id;
  };
  const answer = (owner, night, name, signup) =>
    send('PUT', `/${hub.id}/signups/${owner}/${night}/${ids[name]}`, { status: 'in', ...signup }, asOrganizer);

  // The full 10.
  const full = nightIn(3);
  const vault = await event({ name: 'Sunken Vault', at: full.at, minutes: 180, size: 10, makeup: { tank: 2, healer: 2 } });
  for (const [name, , , , signup] of [...COMING, ...MAYBE, ...OUT]) await answer(vault, full.night, name, signup);
  await send('PUT', `/${hub.id}/moves/${vault}/${full.night}/${ids[BENCHED]}`, { move: 'bench' }, asOrganizer);
  for (const [group, names] of PARTIES.entries()) {
    for (const name of names) await send('PUT', `/${hub.id}/groups/${vault}/${full.night}/${ids[name]}`, { group }, asOrganizer);
  }

  // Short of seats, with one person away that night.
  const thin = nightIn(5);
  const barrow = await event({ name: 'Barrow Run', at: thin.at, minutes: 180, size: 10, makeup: { tank: 2, healer: 3 } });
  for (const name of ['Bramble Oakhart', 'Isolde Marsh', 'Dunmara Vale', 'Fenwick', 'Hollis Brightwater']) {
    await answer(barrow, thin.night, name, name === 'Fenwick' ? { note: 'can bring portals' } : {});
  }
  await answer(barrow, thin.night, 'Peregrin', { status: 'tentative' });
  await answer(barrow, thin.night, 'Sable Thorn', { status: 'out', note: 'computer is still in the shop' });
  await send(
    'PUT',
    `/${hub.id}/people/${ids['Larkspur']}/absences`,
    { absences: [{ from: thin.night, to: thin.night, note: 'at a wedding' }] },
    asOrganizer,
  );

  // A weekly raid.
  const weekly = nightIn(4);
  const hall = await event({
    name: 'Ember Hall', at: weekly.at, minutes: 180, size: 10, makeup: { tank: 2, healer: 3 }, teams: [ember], repeat: 'weekly', skips: [],
  });
  for (const name of ['Mossback', 'Alder Quill', 'Wren Holloway', 'Vesper', 'Yarrow Pike', 'Cinder Voss', 'Tansy Brook', 'Corvane']) {
    await answer(hall, weekly.night, name, {});
  }

  return {
    id: hub.id,
    admin: hub.admin,
    ids,
    tokens,
    /** What a browser keeps to be signed in as the first person, as the organizer. */
    mine,
    teams: { wick, ember },
    events: { vault, barrow, hall },
    nights: { vault: full.night, barrow: thin.night, hall: weekly.night },
  };
}
