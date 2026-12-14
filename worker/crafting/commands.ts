// The crafting command, as Discord registers it: one command, `/craft`, whose subcommands and groups are
// what anvil's fourteen commands were (`/craft whocan`, `/craft prof set`, …). `node scripts/discord-setup.mjs
// --craft <server>` sends it to Discord, so this file and its two imports (`.ts` extensions, nothing else)
// load under plain Node.

import { MAX_NAME, MAX_SKILL, PROFESSIONS } from '../../src/core/crafting/types.ts';
import { RAIDS } from '../../src/core/crafting/raids.ts';

const STRING = 3;
const INTEGER = 4;
const SUBCOMMAND = 1;
const GROUP = 2;
const BOOLEAN = 5;
const USER = 6;
/** Left out, muster uses the character this person last changed, so most people name it once. Discord
 *  wants optional options after the required ones, which is why it comes last where it's optional. */
const character = (required = false) => ({
  name: 'character',
  description: required ? 'Your character’s name' : 'Your character’s name; needed once, then your last one is used',
  type: STRING,
  required,
  autocomplete: true,
  min_length: 2,
  max_length: MAX_NAME,
});

const professionChoice = {
  name: 'profession',
  description: 'Which profession',
  type: STRING,
  required: true,
  choices: PROFESSIONS.map((p) => ({ name: p.name, value: p.id })),
};

const recipe = (description: string) => ({
  name: 'recipe',
  description,
  type: STRING,
  required: true,
  autocomplete: true,
});

/** /craft help's topics. The text for each is in format.ts. */
export const HELP_TOPICS = [
  { key: 'start', name: 'How it works' },
  { key: 'logging', name: 'Logging recipes' },
  { key: 'asking', name: 'Asking for things' },
  { key: 'raids', name: 'Raids and cooldowns' },
  { key: 'officers', name: 'For officers' },
] as const;
export type HelpTopic = (typeof HELP_TOPICS)[number]['key'];

/** anvil's commands as they were, each now one subcommand or group of `/craft`. */
const LEGACY = [
  {
    name: 'help',
    description: 'New here? How muster works and what each command does',
    options: [
      { name: 'topic', description: 'Leave it out for the basics', type: STRING, required: false, choices: HELP_TOPICS.map((t) => ({ name: t.name, value: t.key })) },
      { name: 'share', description: 'Post it in the channel for everyone, not just you', type: BOOLEAN, required: false },
    ],
  },
  {
    name: 'whocan',
    description: 'Who in the guild can make something',
    options: [recipe('What you want made (a Wowhead link works too)')],
  },
  {
    name: 'prof',
    description: 'Start here: your characters’ professions and skill levels',
    options: [
      {
        name: 'set',
        description: 'Your skill in a profession; adds the character if it’s new',
        type: SUBCOMMAND,
        options: [
          professionChoice,
          { name: 'skill', description: `Skill level, 1 to ${MAX_SKILL}`, type: INTEGER, required: true, min_value: 1, max_value: MAX_SKILL },
          character(),
        ],
      },
      {
        name: 'drop',
        description: 'Remove a profession from a character',
        type: SUBCOMMAND,
        options: [professionChoice, character()],
      },
      {
        name: 'forget',
        description: 'Remove a character and everything logged for it',
        type: SUBCOMMAND,
        options: [character(true)],
      },
      {
        name: 'give',
        description: 'Hand a character, with everything logged for it, to someone else',
        type: SUBCOMMAND,
        options: [character(true), { name: 'to', description: 'Who it belongs to now', type: USER, required: true }],
      },
    ],
  },
  {
    name: 'recipe',
    description: 'Recipes a skill doesn’t cover: drops, vendor patterns, reputation, campsites, specialties',
    options: [
      {
        name: 'add',
        description: 'Log a drop or vendor recipe; leave it blank to paste a list',
        type: SUBCOMMAND,
        options: [{ ...recipe('The recipe; leave it out to paste a list, one per line'), required: false }, character()],
      },
      {
        name: 'remove',
        description: 'Take a logged recipe off a character',
        type: SUBCOMMAND,
        options: [recipe('The recipe'), character()],
      },
      {
        name: 'edit',
        description: 'A private web checklist of a character’s recipes',
        type: SUBCOMMAND,
        options: [character()],
      },
    ],
  },
  {
    name: 'want',
    description: 'Ask for something made; pings who can craft it',
    options: [
      recipe('What you want made (a Wowhead link works too)'),
      { name: 'quantity', description: 'How many', type: INTEGER, required: false, min_value: 1, max_value: 200 },
      { name: 'note', description: 'Anything to add, like “I have the mats”', type: STRING, required: false, max_length: 200 },
    ],
  },
  {
    name: 'crafters',
    description: 'Everyone with a profession, highest skill first',
    options: [professionChoice],
  },
  {
    name: 'mine',
    description: 'What you’ve logged for your characters',
    options: [
      {
        name: 'reminders',
        description: 'A message if your entries go a month without an update: on or off',
        type: BOOLEAN,
        required: false,
      },
    ],
  },
  {
    name: 'bounty',
    description: 'Recipes the guild wants found',
    options: [
      {
        name: 'add',
        description: 'Put a bounty on a recipe nobody has (needs Manage Server)',
        type: SUBCOMMAND,
        options: [
          recipe('The recipe the guild wants'),
          { name: 'reward', description: 'Like “50g from the guild bank”', type: STRING, required: false, max_length: 80 },
        ],
      },
      { name: 'remove', description: 'Take a bounty down (needs Manage Server)', type: SUBCOMMAND, options: [recipe('The recipe')] },
      { name: 'list', description: 'Open bounties, and who found the rest', type: SUBCOMMAND },
    ],
  },
  {
    name: 'raid',
    description: 'What a raid needs from the crafters, with buttons to ask',
    options: [
      { name: 'raid', description: 'Which raid', type: STRING, required: true, choices: RAIDS.map((r) => ({ name: r.name, value: r.key })) },
      { name: 'hub', description: 'The hub for it, to count who’s coming', type: STRING, required: false, max_length: 200 },
      { name: 'raiders', description: 'How many are coming, if there’s no hub', type: INTEGER, required: false, min_value: 5, max_value: 40 },
    ],
  },
  {
    name: 'level',
    description: 'Recipes that still give you skill-ups, guild requests first',
    options: [professionChoice, character()],
  },
  {
    name: 'alt',
    description: 'Professions the guild is short of, for a new alt',
  },
  {
    name: 'cooldown',
    description: 'When Mooncloth, transmutes and the Salt Shaker are ready again',
    options: [
      {
        name: 'used',
        description: 'You just used one: muster messages you when it’s ready',
        type: SUBCOMMAND,
        options: [
          { name: 'cooldown', description: 'Which one', type: STRING, required: true, autocomplete: true },
          { name: 'hours_left', description: 'If it wasn’t just now: hours until it’s ready, as the game shows', type: INTEGER, required: false, min_value: 1, max_value: 120 },
          character(),
        ],
      },
      { name: 'list', description: 'Everyone’s cooldowns, and when they’re ready', type: SUBCOMMAND },
    ],
  },
  {
    name: 'board',
    description: 'Post the self-updating crafting board here (needs Manage Server)',
    options: [{ name: 'stop', description: 'Take the board down instead', type: BOOLEAN, required: false }],
  },
  {
    name: 'page',
    description: 'The guild’s crafting page, with every crafter and a search',
    options: [
      { name: 'title', description: 'Name the guild page (needs Manage Server)', type: STRING, required: false, max_length: 60 },
    ],
  },
];

interface Entry {
  name: string;
  description: string;
  options?: unknown[];
}

/** An old command inside `/craft`: a group when it has subcommands of its own, a subcommand when not. */
function nested(c: Entry) {
  const group = c.options?.some((o) => (o as { type?: number }).type === SUBCOMMAND);
  return { type: group ? GROUP : SUBCOMMAND, name: c.name, description: c.description, ...(c.options ? { options: c.options } : {}) };
}

export const COMMAND = {
  name: 'craft',
  description: 'Who in the guild can craft what',
  contexts: [0],
  options: LEGACY.map(nested),
};

/** Discord allows a command's names, descriptions and choice values 8,000 characters in all. */
export const COMMAND_LIMIT = 8000;

// ---- Back to anvil's shape ----

interface Loose {
  name: string;
  type: number;
  options?: Loose[];
}

/**
 * What the handlers read: a `/craft` interaction as the old command it stands for. `/craft whocan recipe:x`
 * becomes the command `whocan` with its options; `/craft prof set …` the command `prof` whose one option is
 * the subcommand `set`. The handlers branch on the command's name (`whocan`, `want` and `bounty` search every
 * recipe, the rest one character's), so this runs before any of them, for commands and for autocomplete.
 */
export function legacy<T extends { data?: { name?: string; options?: Loose[] } }>(i: T): T {
  const first = i.data?.options?.[0];
  if (i.data?.name !== 'craft' || !first) return i;
  const options = first.type === GROUP ? first.options?.slice(0, 1) : first.options;
  return { ...i, data: { ...i.data, name: first.name, options: options ?? [] } };
}
