// Builds `src/core/logs/catalog.json` from a pinned commit of MIT-licensed `wowsims/forever`
// (see NOTICE.md). Run via `npm run logs:catalog` when Forever adds spells, consumables or
// rotation changes; never edit `catalog.json` by hand.

import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WOWSIMS_REPO = 'wowsims/forever';
export const WOWSIMS_COMMIT = 'bac973f933a7a1e6d1fddf366788516a19efa668';
const RAW = `https://raw.githubusercontent.com/${WOWSIMS_REPO}/${WOWSIMS_COMMIT}`;

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/core/logs/catalog.json');

// ConsumableType enum from wowsims/forever proto/common.proto.
const CONSUMABLE_SLOT = {
  1: { slot: 'potion', mode: 'use' },
  2: { slot: 'flask', mode: 'persistent' },
  3: { slot: 'food', mode: 'persistent' },
  4: { slot: 'scroll', mode: 'persistent' },
  5: { slot: 'explosive', mode: 'use' },
  6: { slot: 'imbue', mode: 'persistent' },
  7: { slot: 'prep', mode: 'persistent' },
  10: { slot: 'explosive', mode: 'use' },
  11: { slot: 'elixir', mode: 'persistent' },
  12: { slot: 'conjured', mode: 'use' },
  13: { slot: 'imbue', mode: 'persistent' },
};

// Profession enum from wowsims/forever proto/common.proto (Engineering = 4).
const PROFESSION_NAME = { 4: 'Engineering' };

// Forever consumable buff/cast spell IDs observed in WCL logs that differ from or supplement
// item buffIds in db.json (e.g. multi-variant Well Fed auras, potion ranks, Forever elixirs).
const EXTRA_CONSUMABLES = {
  '4042': { name: 'Healing Potion', slot: 'potion', mode: 'use' },
  '11390': { name: 'Arcane Elixir', slot: 'elixir', mode: 'persistent' },
  '11732': { name: 'Major Healthstone', slot: 'conjured', mode: 'use' },
  '13241': { name: 'Goblin Sapper Charge', slot: 'explosive', mode: 'use', prof: 'Engineering' },
  '15852': { name: 'Dragonbreath Chili', slot: 'food', mode: 'persistent' },
  '16323': { name: 'Juju Power', slot: 'prep', mode: 'persistent' },
  '16325': { name: 'Juju Chill', slot: 'prep', mode: 'persistent' },
  '16326': { name: 'Juju Ember', slot: 'prep', mode: 'persistent' },
  '16327': { name: 'Juju Guile', slot: 'prep', mode: 'persistent' },
  '16329': { name: 'Juju Might', slot: 'prep', mode: 'persistent' },
  '16666': { name: 'Demonic Rune', slot: 'conjured', mode: 'use' },
  '17038': { name: 'Winterfall Firewater', slot: 'prep', mode: 'persistent' },
  '17534': { name: 'Healing Potion', slot: 'potion', mode: 'use' },
  '17538': { name: 'Elixir of the Mongoose', slot: 'elixir', mode: 'persistent' },
  '17539': { name: 'Greater Arcane Elixir', slot: 'elixir', mode: 'persistent' },
  '17626': { name: 'Flask of the Titans', slot: 'flask', mode: 'persistent' },
  '17627': { name: 'Distilled Wisdom', slot: 'flask', mode: 'persistent' },
  '17628': { name: 'Supreme Power', slot: 'flask', mode: 'persistent' },
  '23063': { name: 'Dense Dynamite', slot: 'explosive', mode: 'use', prof: 'Engineering' },
  '27869': { name: 'Dark Rune', slot: 'conjured', mode: 'use' },
  '1248420': { name: 'Well Fed', slot: 'food', mode: 'persistent' },
  '1248422': { name: 'Well Fed', slot: 'food', mode: 'persistent' },
  '1249519': { name: 'Well Fed', slot: 'food', mode: 'persistent' },
  '1249520': { name: 'Well Fed', slot: 'food', mode: 'persistent' },
  '1249927': { name: 'Well Fed', slot: 'food', mode: 'persistent' },
  '1250926': { name: "Greater Cleric's Elixir", slot: 'elixir', mode: 'persistent' },
  '1250948': { name: 'Greater Mageblood Elixir', slot: 'elixir', mode: 'persistent' },
  '1251924': { name: 'Greater Spellblasting Potion', slot: 'potion', mode: 'use' },
  '1251931': { name: 'Superior Spellblasting Potion', slot: 'potion', mode: 'use' },
  '1251932': { name: 'Major Spellblasting Potion', slot: 'potion', mode: 'use' },
  '1251940': { name: 'Major Frenzy Potion', slot: 'potion', mode: 'use' },
  '1252558': { name: 'Potion of Elemental Purging', slot: 'potion', mode: 'use' },
  '1317268': { name: 'Holy Hand Grenade', slot: 'explosive', mode: 'use', prof: 'Engineering' },
};

// Name-based consumable fallback for buffs whose WCL aura name differs from item name or
// uses an alternate rank spell ID (e.g. Elixir of Giants -> "Greater Strength").
const CONSUMABLE_NAMES = {
  'Supreme Power': { slot: 'flask', mode: 'persistent' },
  'Flask of Supreme Power': { slot: 'flask', mode: 'persistent' },
  'Distilled Wisdom': { slot: 'flask', mode: 'persistent' },
  'Flask of Distilled Wisdom': { slot: 'flask', mode: 'persistent' },
  'Flask of the Titans': { slot: 'flask', mode: 'persistent' },
  'Elixir of the Mongoose': { slot: 'elixir', mode: 'persistent' },
  'Greater Arcane Elixir': { slot: 'elixir', mode: 'persistent' },
  'Arcane Elixir': { slot: 'elixir', mode: 'persistent' },
  'Greater Strength': { slot: 'elixir', mode: 'persistent' },
  'Greater Intellect': { slot: 'elixir', mode: 'persistent' },
  'Greater Agility': { slot: 'elixir', mode: 'persistent' },
  'Elixir of the Sages': { slot: 'elixir', mode: 'persistent' },
  'Elixir of Shadow Power': { slot: 'elixir', mode: 'persistent' },
  'Elixir of Greater Firepower': { slot: 'elixir', mode: 'persistent' },
  'Elixir of Frost Power': { slot: 'elixir', mode: 'persistent' },
  'Elixir of Fortitude': { slot: 'elixir', mode: 'persistent' },
  'Elixir of Superior Defense': { slot: 'elixir', mode: 'persistent' },
  'Mageblood Potion': { slot: 'elixir', mode: 'persistent' },
  "Greater Cleric's Elixir": { slot: 'elixir', mode: 'persistent' },
  'Greater Mageblood Elixir': { slot: 'elixir', mode: 'persistent' },
  'Well Fed': { slot: 'food', mode: 'persistent' },
  'Dragonbreath Chili': { slot: 'food', mode: 'persistent' },
  'Winterfall Firewater': { slot: 'prep', mode: 'persistent' },
  'Juju Power': { slot: 'prep', mode: 'persistent' },
  'Juju Might': { slot: 'prep', mode: 'persistent' },
  'Juju Guile': { slot: 'prep', mode: 'persistent' },
  'Juju Ember': { slot: 'prep', mode: 'persistent' },
  'Juju Chill': { slot: 'prep', mode: 'persistent' },
  'Juju Flurry': { slot: 'prep', mode: 'use' },
  'Strike of the Scorpok': { slot: 'prep', mode: 'persistent' },
  'Rage of Ages': { slot: 'prep', mode: 'persistent' },
  'Infallible Mind': { slot: 'prep', mode: 'persistent' },
  'Spirit of Boar': { slot: 'prep', mode: 'persistent' },
  'Spiritual Domination': { slot: 'prep', mode: 'persistent' },
  'Rumsey Rum Black Label': { slot: 'prep', mode: 'persistent' },
  'Rumsey Rum Dark': { slot: 'prep', mode: 'persistent' },
  'Rumsey Rum Light': { slot: 'prep', mode: 'persistent' },
  "Kreeg's Stout Beatdown": { slot: 'prep', mode: 'persistent' },
  'Gordok Green Grog': { slot: 'prep', mode: 'persistent' },
  'Restore Mana': { slot: 'potion', mode: 'use' },
  'Major Mana Potion': { slot: 'potion', mode: 'use' },
  'Major Healing Potion': { slot: 'potion', mode: 'use' },
  'Healing Potion': { slot: 'potion', mode: 'use' },
  'Mighty Rage Potion': { slot: 'potion', mode: 'use' },
  'Free Action': { slot: 'potion', mode: 'use' },
  'Limited Invulnerability': { slot: 'potion', mode: 'use' },
  'Greater Spellblasting Potion': { slot: 'potion', mode: 'use' },
  'Superior Spellblasting Potion': { slot: 'potion', mode: 'use' },
  'Major Spellblasting Potion': { slot: 'potion', mode: 'use' },
  'Major Frenzy Potion': { slot: 'potion', mode: 'use' },
  'Potion of Elemental Purging': { slot: 'potion', mode: 'use' },
  'Dark Rune': { slot: 'conjured', mode: 'use' },
  'Demonic Rune': { slot: 'conjured', mode: 'use' },
  'Major Healthstone': { slot: 'conjured', mode: 'use' },
  'Thistle Tea': { slot: 'conjured', mode: 'use' },
  'Goblin Sapper Charge': { slot: 'explosive', mode: 'use', prof: 'Engineering' },
  'Dense Dynamite': { slot: 'explosive', mode: 'use', prof: 'Engineering' },
  'Thorium Grenade': { slot: 'explosive', mode: 'use', prof: 'Engineering' },
  'Holy Hand Grenade': { slot: 'explosive', mode: 'use', prof: 'Engineering' },
};

// Name-based fallback for gear/enchant/racial procs that appear in Forever logs without matching
// a class spell (e.g. Crusader enchant -> Holy Strength, Forever trinket/set procs).
const GEAR_NAMES = {
  Destiny: { kind: 'gear-proc', item: 'Destiny' },
  'Holy Strength': { kind: 'enchant-proc', item: 'Crusader enchant' },
  'Flame Lash': { kind: 'gear-proc', item: 'Heart of Wyrmthalak' },
  'Damage Sigmoid': { kind: 'gear-use', item: 'Adaptive Combat Assistant' },
  'Sigmoid Revenge': { kind: 'gear-proc', item: 'Adaptive Combat Assistant' },
  'Draconic Infused Emblem': { kind: 'gear-proc', item: 'Draconic Infused Emblem' },
  "Blackhand's Breadth": { kind: 'gear-use', item: "Blackhand's Breadth" },
  'Analyzing Weaknesses': { kind: 'gear-use', item: 'Weakness Analyzer' },
  'Strength of Stone': { kind: 'gear-proc', item: 'Gear proc' },
  "Crusader's Wrath": { kind: 'gear-proc', item: 'Gear / set proc' },
  'Touch of the Grave': { kind: 'gear-proc', item: 'Undead racial proc' },
};

// Healer HoTs, absorbs and healer-applied buffs that clutter DPS/tank ability and raid-buff tables.
const EXTERNAL_NAMES = [
  'Renew',
  'Rejuvenation',
  'Regrowth',
  'Wild Growth',
  'Lifebloom',
  'Prayer of Mending',
  'Power Word: Shield',
  'Inspiration',
  'Ancestral Fortitude',
  'Abolish Poison',
  'Abolish Disease',
  'Fear Ward',
  'Earth Shield',
  'Riptide',
  'Divine Aegis',
  'Lightwell Renew',
];

// Additional raid buff names (including both Greater and single-target versions) alongside the
// ones parsed from wowsims/forever sim/core/buffs/buffs_auto_gen.go.
const EXTRA_RAID_BUFF_NAMES = [
  'Arcane Intellect',
  'Arcane Brilliance',
  'Power Word: Fortitude',
  'Prayer of Fortitude',
  'Divine Spirit',
  'Prayer of Spirit',
  'Shadow Protection',
  'Prayer of Shadow Protection',
  'Mark of the Wild',
  'Gift of the Wild',
  'Blessing of Kings',
  'Greater Blessing of Kings',
  'Blessing of Might',
  'Greater Blessing of Might',
  'Blessing of Wisdom',
  'Greater Blessing of Wisdom',
  'Blessing of Salvation',
  'Greater Blessing of Salvation',
  'Blessing of Light',
  'Greater Blessing of Light',
  'Blessing of Sanctuary',
  'Greater Blessing of Sanctuary',
  'Battle Shout',
  'Blood Pact',
  'Leader of the Pack',
  'Moonkin Aura',
  'Trueshot Aura',
  'Devotion Aura',
  'Retribution Aura',
  'Concentration Aura',
  'Fire Resistance Aura',
  'Frost Resistance Aura',
  'Shadow Resistance Aura',
  'Aspect of the Wild',
  'Windfury Totem',
  'Grace of Air Totem',
  'Strength of Earth Totem',
  'Mana Spring Totem',
  'Mana Tide Totem',
  'Flametongue Totem',
  'Stoneskin Totem',
  'Fire Resistance Totem',
  'Frost Resistance Totem',
  'Nature Resistance Totem',
  'Thorns',
  'Power Infusion',
  'Innervate',
  'Furious Howl',
  "Headmaster's Charge",
];

// WoWSims Forever spec definitions: each points to its pinned APL file(s) in wowsims/forever and
// gives the spec's plain-English Forever rotation summary, extra/optional tech, linked damage/buff
// rows and class self-buffs so every spec reads like a WoW player wrote it.
const SPEC_SOURCES = {
  'Paladin:Retribution': {
    url: 'https://www.wowsims.com/forever/paladin/retribution/',
    apl: 'ui/specs/paladin/retribution/apls/default.apl.siml',
    summary:
      'Maintain Seal of Command, twist to Seal of Righteousness at 3 Echo stacks under Unsealed Wrath, and cast Judgement, Holy Strike, and Hammer of Wrath (<20%) on cooldown.',
    extraCore: ['Melee', 'Judgement of Command', 'Judgement of Righteousness', 'Echo of Command', 'Echo of Righteousness'],
    cooldowns: ['Vengeance', 'Avenging Wrath'],
    ownBuffs: ['Seal of Command', 'Seal of Righteousness', 'Seal of the Crusader', 'Seal of Wisdom', 'Seal of Light', 'Seal of Fury', 'Echo of Command', 'Echo of Righteousness', 'Echo of Fury', 'Echo of Wisdom', 'Echo of Light', 'Echo of Justice', 'Vengeance', 'Consecration', 'Divine Shield'],
    extras: [
      {
        name: 'Manual Crowd Pummeler opener',
        spells: ['Haste', 'Seal of Fury', 'Echo of Fury', 'Manual Crowd Pummeler'],
        note: 'Optional pre-pull MCP swap for haste burst (twists SoR/SoF while active).',
      },
    ],
  },
  'Paladin:Protection': {
    url: 'https://www.wowsims.com/forever/paladin/protection/',
    apl: 'ui/specs/paladin/protection/apls/default.apl.siml',
    summary:
      'Keep Holy Shield, Righteous Fury, and Seal of Fury active; use Judgement, Holy Strike, and Consecration for snap and sustained threat.',
    extraCore: ['Melee', 'Holy Shield', 'Consecration', 'Judgement', 'Holy Strike', 'Seal of Fury', 'Echo of Fury'],
    cooldowns: ['Righteous Fury', 'Divine Protection', 'Divine Shield'],
    ownBuffs: ['Holy Shield', 'Righteous Fury', 'Seal of Fury', 'Echo of Fury', 'Seal of Righteousness', 'Seal of Wisdom', 'Seal of Light', 'Consecration', 'Redoubt', 'Reckoning'],
    extras: [],
  },
  'Paladin:Holy': {
    url: 'https://www.wowsims.com/forever/paladin/holy/',
    summary: 'Heal assignments with Flash of Light, Holy Light, and Holy Shock while keeping blessings and mana regen steady.',
    extraCore: ['Flash of Light', 'Holy Light', 'Holy Shock'],
    cooldowns: ['Divine Favor', 'Divine Illumination', 'Lay on Hands'],
    ownBuffs: ['Divine Favor', 'Seal of Wisdom', 'Seal of Light', 'Illumination', 'Divine Shield'],
    extras: [],
  },
  'Mage:Fire': {
    url: 'https://www.wowsims.com/forever/mage/dps/',
    apl: 'ui/specs/mage/dps/apls/deepFire.apl.json',
    summary: 'Keep Scorch stacks up if assigned, weave Fire Blast / Pyroblast procs, and chain Fireball with Combustion on burst windows.',
    extraCore: ['Fireball', 'Ignite', 'Scorch', 'Fire Blast', 'Pyroblast'],
    cooldowns: ['Combustion', 'Presence of Mind', 'Blood Fury', 'Berserking'],
    ownBuffs: ['Combustion', 'Hot Streak', 'Clearcasting', 'Presence of Mind', 'Fire Power', 'Molten Armor', 'Mage Armor'],
    extras: [],
  },
  'Mage:Arcane': {
    url: 'https://www.wowsims.com/forever/mage/dps/',
    apl: 'ui/specs/mage/dps/apls/arcane.apl.json',
    summary: 'Cycle Arcane Blast and spend Missile Barrage procs on Arcane Missiles while pacing mana around Arcane Power and Evocation.',
    extraCore: ['Arcane Blast', 'Arcane Missiles', 'Missile Barrage', 'Evocation'],
    cooldowns: ['Arcane Power', 'Presence of Mind', 'Evocation'],
    ownBuffs: ['Missile Barrage', 'Arcane Power', 'Clearcasting', 'Presence of Mind', 'Mage Armor'],
    extras: [],
  },
  'Mage:Frost': {
    url: 'https://www.wowsims.com/forever/mage/dps/',
    apl: 'ui/specs/mage/dps/apls/frost.apl.json',
    summary: 'Spam Frostbolt continuously, pairing Cold Snap / Icy Veins and cooldowns on burst windows.',
    extraCore: ['Frostbolt', 'Ice Lance', 'Cone of Cold'],
    cooldowns: ['Cold Snap', 'Icy Veins', 'Evocation'],
    ownBuffs: ['Clearcasting', 'Fingers of Frost', 'Brain Freeze', 'Icy Veins', 'Ice Barrier', 'Mage Armor'],
    extras: [],
  },
  'Warrior:Fury': {
    url: 'https://www.wowsims.com/forever/warrior/dps/',
    apl: 'ui/specs/warrior/dps/apls/fury.apl.json',
    summary: 'Cast Bloodthirst and Whirlwind on cooldown, dump excess rage into Heroic Strike, and switch to Execute below 20%.',
    extraCore: ['Melee', 'Bloodthirst', 'Whirlwind', 'Heroic Strike', 'Execute', 'Hamstring'],
    cooldowns: ['Death Wish', 'Recklessness', 'Bloodrage', 'Blood Fury', 'Berserking'],
    ownBuffs: ['Flurry', 'Enrage', 'Death Wish', 'Recklessness', 'Berserker Rage', 'Bloodrage'],
    extras: [],
  },
  'Warrior:Arms': {
    url: 'https://www.wowsims.com/forever/warrior/dps/',
    apl: 'ui/specs/warrior/dps/apls/arms.apl.json',
    summary: 'Use Mortal Strike on cooldown, weave Overpower procs and Whirlwind/Slam around swing timers, and Execute below 20%.',
    extraCore: ['Melee', 'Mortal Strike', 'Overpower', 'Whirlwind', 'Execute', 'Heroic Strike', 'Deep Wounds'],
    cooldowns: ['Death Wish', 'Recklessness', 'Sweeping Strikes', 'Bloodrage'],
    ownBuffs: ['Flurry', 'Enrage', 'Death Wish', 'Recklessness', 'Sweeping Strikes', 'Berserker Rage'],
    extras: [],
  },
  'Warrior:Protection': {
    url: 'https://www.wowsims.com/forever/warrior/protection/',
    apl: 'ui/specs/warrior/protection/apls/default.apl.json',
    summary: 'Prioritize Shield Slam and Revenge on cooldown, maintain Shield Block for mitigation, and weave Sunder Armor / Heroic Strike.',
    extraCore: ['Melee', 'Shield Slam', 'Revenge', 'Sunder Armor', 'Heroic Strike', 'Shield Block'],
    cooldowns: ['Shield Wall', 'Last Stand', 'Bloodrage', 'Death Wish'],
    ownBuffs: ['Shield Block', 'Shield Wall', 'Last Stand', 'Berserker Rage', 'Bloodrage'],
    extras: [],
  },
  'Rogue:Combat': {
    url: 'https://www.wowsims.com/forever/rogue/dps/',
    apl: 'ui/specs/rogue/dps/apls/default.apl.json',
    summary: 'Maintain near-100% Slice and Dice uptime, build with Sinister Strike (or Backstab), and spend excess combo points on Eviscerate or Rupture.',
    extraCore: ['Melee', 'Sinister Strike', 'Slice and Dice', 'Eviscerate', 'Rupture', 'Instant Poison', 'Deadly Poison'],
    cooldowns: ['Adrenaline Rush', 'Blade Flurry', 'Thistle Tea'],
    ownBuffs: ['Slice and Dice', 'Adrenaline Rush', 'Blade Flurry', 'Evasion', 'Sprint', 'Cold Blood'],
    extras: [],
  },
  'Rogue:Assassination': {
    url: 'https://www.wowsims.com/forever/rogue/dps/',
    apl: 'ui/specs/rogue/dps/apls/default.apl.json',
    summary: 'Keep Slice and Dice up, build with Backstab/Mutilate, and spend combo points cleanly without energy capping.',
    extraCore: ['Melee', 'Backstab', 'Slice and Dice', 'Eviscerate', 'Rupture'],
    cooldowns: ['Cold Blood', 'Thistle Tea'],
    ownBuffs: ['Slice and Dice', 'Cold Blood', 'Relentless Strikes'],
    extras: [],
  },
  'Rogue:Subtlety': {
    url: 'https://www.wowsims.com/forever/rogue/dps/',
    apl: 'ui/specs/rogue/dps/apls/default.apl.json',
    summary: 'Maintain Slice and Dice and Hemorrhage/Ghostly Strike, spending combo points on Eviscerate or Rupture.',
    extraCore: ['Melee', 'Hemorrhage', 'Ghostly Strike', 'Slice and Dice', 'Eviscerate', 'Rupture'],
    cooldowns: ['Preparation', 'Premeditation'],
    ownBuffs: ['Slice and Dice', 'Ghostly Strike', 'Master of Subtlety'],
    extras: [],
  },
  'Hunter:BeastMastery': {
    url: 'https://www.wowsims.com/forever/hunter/dps/',
    apl: 'ui/specs/hunter/dps/apls/default.apl.siml',
    summary: 'Keep Auto Shot unclipped, fit Aimed Shot and Multi-Shot between swings, keep Serpent Sting/Hawk rolling, and pair Bestial Wrath with Rapid Fire.',
    extraCore: ['Auto Shot', 'Aimed Shot', 'Multi-Shot', 'Arcane Shot', 'Serpent Sting', 'Kill Command'],
    cooldowns: ['Bestial Wrath', 'Rapid Fire', 'Quick Shots', 'Blood Fury', 'Berserking'],
    ownBuffs: ['Quick Shots', 'Rapid Fire', 'Bestial Wrath', 'Aspect of the Hawk', 'Ferocious Inspiration', 'The Beast Within'],
    extras: [
      {
        name: 'Melee weaving',
        spells: ['Raptor Strike', 'Wing Clip', 'Mongoose Bite', 'Strider Kick', 'Melee'],
        note: 'Optional melee weave between Auto Shots for extra damage.',
      },
    ],
  },
  'Hunter:Marksmanship': {
    url: 'https://www.wowsims.com/forever/hunter/dps/',
    apl: 'ui/specs/hunter/dps/apls/default.apl.siml',
    summary: 'Weave Aimed Shot and Multi-Shot around Auto Shot without clipping swings, and align Rapid Fire with haste procs.',
    extraCore: ['Auto Shot', 'Aimed Shot', 'Multi-Shot', 'Arcane Shot', 'Serpent Sting'],
    cooldowns: ['Rapid Fire', 'Quick Shots', 'Readiness', 'Blood Fury', 'Berserking'],
    ownBuffs: ['Quick Shots', 'Rapid Fire', 'Aspect of the Hawk', 'Trueshot Aura'],
    extras: [
      {
        name: 'Melee weaving',
        spells: ['Raptor Strike', 'Wing Clip', 'Mongoose Bite', 'Strider Kick', 'Melee'],
        note: 'Optional melee weave between Auto Shots for extra damage.',
      },
    ],
  },
  'Hunter:Survival': {
    url: 'https://www.wowsims.com/forever/hunter/dps/',
    apl: 'ui/specs/hunter/dps/apls/default.apl.siml',
    summary: 'Weave Raptor Strike, traps, and ranged shots around swing timers according to your Survival build.',
    extraCore: ['Auto Shot', 'Melee', 'Raptor Strike', 'Aimed Shot', 'Multi-Shot', 'Explosive Trap', 'Immolation Trap'],
    cooldowns: ['Rapid Fire', 'Quick Shots', 'Deterrence'],
    ownBuffs: ['Quick Shots', 'Rapid Fire', 'Aspect of the Hawk', 'Aspect of the Monkey'],
    extras: [],
  },
  'Druid:Balance': {
    url: 'https://www.wowsims.com/forever/druid/balance/',
    apl: 'ui/specs/druid/balance/defaults.siml',
    summary: 'Maintain Moonfire and Insect Swarm, cast Wrath to trigger Eclipse, and spend Eclipse charges on Starfire.',
    extraCore: ['Starfire', 'Wrath', 'Moonfire', 'Insect Swarm'],
    cooldowns: ['Innervate', 'Read Leyline'],
    ownBuffs: ['Moonkin Form', 'Eclipse', 'Clearcasting', 'Nature\'s Grace', 'Omen of Clarity'],
    extras: [],
  },
  'Druid:Feral': {
    url: 'https://www.wowsims.com/forever/druid/feralcat/',
    apl: 'ui/specs/druid/feralcat/apls/adaptive.apl.siml',
    summary: 'Maintain Faerie Fire and Rip, build combo points with Shred/Mangle, powershift for energy, and spend excess points on Ferocious Bite.',
    extraCore: ['Melee', 'Shred', 'Rip', 'Ferocious Bite', 'Rake', 'Faerie Fire', 'Cat Form'],
    cooldowns: ["Tiger's Fury", 'Dash', "Elune's Light"],
    ownBuffs: ['Cat Form', "Tiger's Fury", 'Clearcasting', 'Omen of Clarity', 'Prowl', 'Predatory Strikes'],
    extras: [
      {
        name: 'Manual Crowd Pummeler opener',
        spells: ['Haste', 'Manual Crowd Pummeler'],
        note: 'Optional pre-pull MCP swap for haste burst.',
      },
    ],
  },
  'Druid:Guardian': {
    url: 'https://www.wowsims.com/forever/druid/feralbear/',
    apl: 'ui/specs/druid/feralbear/apls/adaptive.apl.siml',
    summary: 'Keep Dire Bear Form, Faerie Fire, and Maul queued with Swipe/Lacerate/Mangle for steady threat and mitigation.',
    extraCore: ['Melee', 'Maul', 'Swipe', 'Faerie Fire', 'Demoralizing Roar'],
    cooldowns: ['Enrage', 'Frenzied Regeneration', 'Barkskin'],
    ownBuffs: ['Dire Bear Form', 'Bear Form', 'Enrage', 'Barkskin', 'Frenzied Regeneration', 'Omen of Clarity'],
    extras: [],
  },
  'Druid:Restoration': {
    url: 'https://www.wowsims.com/forever/druid/restoration/',
    summary: 'Cover raid damage with HoTs (Rejuvenation, Wild Growth, Regrowth) and Swiftmend / Healing Touch as assigned.',
    extraCore: ['Rejuvenation', 'Wild Growth', 'Regrowth', 'Healing Touch', 'Swiftmend'],
    cooldowns: ["Nature's Swiftness", 'Innervate', 'Tranquility'],
    ownBuffs: ["Nature's Swiftness", "Nature's Grace", 'Clearcasting', 'Tree of Life'],
    extras: [],
  },
  'Priest:Shadow': {
    url: 'https://www.wowsims.com/forever/priest/dps/',
    apl: 'ui/specs/priest/dps/defaults.siml',
    summary: 'Stay in Shadowform, keep Shadow Word: Pain (and Devouring Plague) up, cast Mind Blast and Shadow Word: Death on cooldown, and fill with Mind Flay.',
    extraCore: ['Shadow Word: Pain', 'Mind Blast', 'Mind Flay', 'Shadow Word: Death', 'Devouring Plague'],
    cooldowns: ['Inner Focus', 'Dark Sacrifice', 'Vampiric Embrace'],
    ownBuffs: ['Shadowform', 'Inner Focus', 'Vampiric Embrace', 'Shadow Weaving', 'Dark Sacrifice'],
    extras: [],
  },
  'Priest:Holy': {
    url: 'https://www.wowsims.com/forever/priest/healer/',
    summary: 'Keep Prayer of Mending bouncing, cover raid spikes with Prayer of Healing / Circle of Healing, and spot-heal with Flash/Greater Heal and Renew.',
    extraCore: ['Greater Heal', 'Flash Heal', 'Renew', 'Prayer of Mending', 'Prayer of Healing', 'Power Word: Shield'],
    cooldowns: ['Inner Focus', 'Power Infusion', 'Divine Spirit'],
    ownBuffs: ['Inner Focus', 'Surge of Light', 'Spirit of Redemption', 'Holy Concentration'],
    extras: [],
  },
  'Priest:Discipline': {
    url: 'https://www.wowsims.com/forever/priest/healer/',
    summary: 'Prevent incoming damage with Power Word: Shield and Prayer of Mending while weaving Flash/Greater Heal and Power Infusion.',
    extraCore: ['Power Word: Shield', 'Prayer of Mending', 'Flash Heal', 'Greater Heal', 'Renew'],
    cooldowns: ['Power Infusion', 'Inner Focus'],
    ownBuffs: ['Inner Focus', 'Power Infusion', 'Focused Will'],
    extras: [],
  },
  'Shaman:Elemental': {
    url: 'https://www.wowsims.com/forever/shaman/elemental/',
    apl: 'ui/specs/shaman/elemental/defaults.siml',
    summary: 'Keep assigned totems and Flame Shock active, weave Chain Lightning off cooldown, and spam Lightning Bolt with Elemental Mastery.',
    extraCore: ['Lightning Bolt', 'Chain Lightning', 'Flame Shock', 'Searing Totem', 'Fire Nova'],
    cooldowns: ['Elemental Mastery', 'Mana Tide Totem', 'Blood Fury', 'Berserking'],
    ownBuffs: ['Elemental Mastery', 'Clearcasting', 'Water Shield', 'Lightning Shield', 'Elemental Focus'],
    extras: [],
  },
  'Shaman:Enhancement': {
    url: 'https://www.wowsims.com/forever/shaman/enhancement/',
    apl: 'ui/specs/shaman/enhancement/defaults.siml',
    summary: 'Keep Windfury/Strength of Earth/Fire totems and Flame Shock active, press Stormstrike and Earth Shock on cooldown, and spend 5-stack Maelstrom Weapon on Lightning Bolt.',
    extraCore: ['Melee', 'Stormstrike', 'Earth Shock', 'Flame Shock', 'Lightning Bolt', 'Fire Nova', 'Windfury Attack'],
    cooldowns: ['Blood Fury', 'Berserking', 'Shamanistic Rage'],
    ownBuffs: ['Flurry', 'Maelstrom Weapon', 'Water Shield', 'Lightning Shield', 'Clearcasting', 'Shamanistic Rage'],
    extras: [
      {
        name: 'Manual Crowd Pummeler opener',
        spells: ['Haste', 'Manual Crowd Pummeler'],
        note: 'Optional pre-pull MCP swap for haste burst.',
      },
    ],
  },
  'Shaman:Restoration': {
    url: 'https://www.wowsims.com/forever/shaman/restoration/',
    apl: 'ui/specs/shaman/restoration/rotations/chain_heal.apl.json',
    summary: 'Keep party/raid totems and Water Shield up, anchor raid healing with Chain Heal, and spot-heal tanks with Healing Wave / Lesser Healing Wave.',
    extraCore: ['Chain Heal', 'Healing Wave', 'Lesser Healing Wave', 'Water Shield'],
    cooldowns: ["Nature's Swiftness", 'Mana Tide Totem'],
    ownBuffs: ['Water Shield', "Nature's Swiftness", 'Tidal Waves', 'Healing Way', 'Ancestral Awakening'],
    extras: [],
  },
  'Warlock:Affliction': {
    url: 'https://www.wowsims.com/forever/warlock/dps/',
    apl: 'ui/specs/warlock/dps/builds/aff_wrack.build.json',
    summary: 'Maintain your assigned Curse, Corruption, and Unstable Affliction / Siphon Life with minimal clipping, weave Shadow Bolt filler, and Life Tap on movement.',
    extraCore: ['Shadow Bolt', 'Corruption', 'Curse of Agony', 'Curse of Doom', 'Curse of the Elements', 'Curse of Shadow', 'Curse of Recklessness', 'Siphon Life', 'Life Tap', 'Drain Soul'],
    cooldowns: ['Amplify Curse', 'Nightfall', 'Blood Fury'],
    ownBuffs: ['Shadow Trance', 'Amplify Curse', 'Demon Armor', 'Fel Armor', 'Soul Link', 'Shadow Mastery'],
    extras: [],
  },
  'Warlock:Demonology': {
    url: 'https://www.wowsims.com/forever/warlock/dps/',
    apl: 'ui/specs/warlock/dps/builds/demo_shadow_brand.build.json',
    summary: 'Keep assigned Curse, Corruption, and Immolate active alongside pet damage, filling with Shadow Bolt / Incinerate and pacing Life Tap.',
    extraCore: ['Shadow Bolt', 'Corruption', 'Immolate', 'Curse of Doom', 'Curse of Agony', 'Curse of the Elements', 'Life Tap'],
    cooldowns: ['Demonic Sacrifice', 'Fel Domination', 'Amplify Curse'],
    ownBuffs: ['Demonic Sacrifice', 'Master Demonologist', 'Soul Link', 'Shadow Trance', 'Demon Armor', 'Fel Armor'],
    extras: [],
  },
  'Warlock:Destruction': {
    url: 'https://www.wowsims.com/forever/warlock/dps/',
    apl: 'ui/specs/warlock/dps/builds/destro.build.json',
    summary: 'Keep assigned Curse and Immolate up, cast Conflagrate / Shadowburn on cooldown, and chain Shadow Bolt or Soul Fire / Incinerate.',
    extraCore: ['Shadow Bolt', 'Immolate', 'Conflagrate', 'Shadowburn', 'Searing Pain', 'Corruption', 'Life Tap'],
    cooldowns: ['Amplify Curse', 'Demonic Sacrifice'],
    ownBuffs: ['Shadow Trance', 'Demonic Sacrifice', 'Backdraft', 'Demon Armor', 'Fel Armor'],
    extras: [],
  },
};

const titleCase = (snake) =>
  snake
    .replace(/_\d+(?:_tag\d+)?$/g, '')
    .replace(/_rank\d+$/g, '')
    .replace(/_tag\d+$/g, '')
    .split('_')
    .filter(Boolean)
    .map((w) => (['of', 'the', 'and', 'to', 'in'].includes(w) ? w : w[0].toUpperCase() + w.slice(1)))
    .join(' ')
    .replace(/^Of /, 'Of ')
    .replace(/^The /, 'The ')
    .replace(/\bShadow Word\b/g, 'Shadow Word:')
    .replace(/\bPower Word\b/g, 'Power Word:')
    .replace(/\bMulti Shot\b/g, 'Multi-Shot')
    .replace(/\bHunters Mark\b/g, "Hunter's Mark")
    .replace(/\bTigers Fury\b/g, "Tiger's Fury")
    .replace(/\bNatures Swiftness\b/g, "Nature's Swiftness")
    .replace(/\bElunes Light\b/g, "Elune's Light");

// Global racial cooldowns and non-rotation stance/utility spells that appear in APLs.
const GLOBAL_COOLDOWNS = new Set([
  'Blood Fury',
  'Berserking',
  'Eureka',
  'Eureka!',
  "Elune's Light",
  'Stoneform',
  'Read Leyline',
  'Vanish',
  'Preparation',
  'Premeditation',
  'Cold Blood',
  'Adrenaline Rush',
  'Blade Flurry',
  'Recklessness',
  'Retaliation',
  'Shield Wall',
  'Sweeping Strikes',
  'Death Wish',
  'Berserker Rage',
  'Combustion',
  'Arcane Power',
  'Presence of Mind',
  'Evocation',
  'Rapid Fire',
  'Bestial Wrath',
  'Elemental Mastery',
  'Inner Focus',
]);

const NON_CORE_UTILITY = new Set([
  'Battle Stance',
  'Berserker Stance',
  'Defensive Stance',
  'Charge',
  'Intercept',
  'Feral Charge Bear',
  'Cat Form',
  'Bear Form',
  'Dire Bear Form',
  'Shadowform',
  'Water Shield',
  'Ice Barrier',
  'Retribution Aura',
]);

function parseSimlSpells(text) {
  const spells = [];
  const seen = new Set();
  const add = (raw) => {
    if (!raw || raw.startsWith('other.') || raw.startsWith('item.')) return;
    const name = titleCase(raw);
    if (!seen.has(name)) {
      seen.add(name);
      spells.push(name);
    }
  };
  // Split into `priority:` and named `group "Name":` blocks; only walk groups referenced from `priority:`.
  const blocks = new Map();
  let current = null;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    if (/^priority:\s*$/.test(trimmed)) {
      current = '__priority__';
      blocks.set(current, []);
      continue;
    }
    const g = /^group\s+"([^"]+)":\s*$/.exec(trimmed);
    if (g) {
      current = g[1];
      blocks.set(current, []);
      continue;
    }
    if (/^[a-z_]+:\s*$/.test(trimmed) && !line.startsWith(' ')) {
      current = null;
      continue;
    }
    if (current) blocks.get(current).push(trimmed);
  }
  const visited = new Set();
  const walk = (name) => {
    if (visited.has(name)) return;
    visited.add(name);
    for (const line of blocks.get(name) ?? []) {
      const ref = /\bgroup\s+"([^"]+)"/.exec(line);
      if (ref) walk(ref[1]);
      for (const m of line.matchAll(/\b(?:cast|channel)\s+([a-z0-9_.]+)/g)) add(m[1]);
      for (const m of line.matchAll(/\bmultidot\(\s*([a-z0-9_.]+)/g)) add(m[1]);
    }
  };
  walk('__priority__');
  return spells;
}

function parseJsonAplSpells(json, spellNameById) {
  const spells = [];
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    for (const key of ['castSpell', 'channelSpell', 'multidot', 'castFriendlySpell']) {
      const id = node[key]?.spellId?.spellId;
      if (typeof id === 'number' && spellNameById.has(id)) {
        const name = spellNameById.get(id);
        if (!seen.has(name)) {
          seen.add(name);
          spells.push(name);
        }
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (k !== 'prepullActions') visit(v);
    }
  };
  visit(json.player?.rotation ?? json);
  return spells;
}

async function fetchText(path) {
  const res = await fetch(`${RAW}/${path}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
  return res.text();
}

async function main() {
  console.log(`Fetching wowsims/forever @ ${WOWSIMS_COMMIT.slice(0, 10)}...`);
  const [dbText, buffsGo, manifestGo] = await Promise.all([
    fetchText('assets/database/db.json'),
    fetchText('sim/core/buffs/buffs_auto_gen.go'),
    fetchText('tools/database/buffmanifest/buffs.go'),
  ]);
  const db = JSON.parse(dbText);

  const spellNameById = new Map();
  for (const s of db.spellIcons ?? []) {
    if (typeof s.id === 'number' && typeof s.name === 'string') spellNameById.set(s.id, s.name);
  }

  // 1. Consumables from db.json (435+ Forever items) + observed Forever overrides.
  const consumables = {};
  for (const c of db.consumables ?? []) {
    const meta = CONSUMABLE_SLOT[c.type] ?? { slot: 'prep', mode: 'persistent' };
    const prof = PROFESSION_NAME[c.requiredProfession];
    for (const eff of c.itemEffects ?? []) {
      if (typeof eff.buffId !== 'number') continue;
      const entry = { name: c.name, slot: meta.slot, mode: meta.mode };
      if (prof) entry.prof = prof;
      consumables[String(eff.buffId)] = entry;
    }
  }
  for (const [id, entry] of Object.entries(EXTRA_CONSUMABLES)) {
    consumables[id] = entry;
  }

  // 2. Raid buffs from sim/core/buffs/buffs_auto_gen.go.
  const raidBuffIds = new Set();
  const raidBuffNames = new Set(EXTRA_RAID_BUFF_NAMES);
  for (const m of buffsGo.matchAll(/spelldata\.MustFind\((\d+)\)/g)) {
    raidBuffIds.add(Number(m[1]));
  }
  for (const m of buffsGo.matchAll(/Label:\s*"([^"]+)"/g)) {
    raidBuffNames.add(m[1]);
  }
  // Known single/greater ranks seen in Forever WCL logs.
  for (const id of [10293, 11551, 11766, 11767, 19854, 20190, 20217, 20906, 21564, 21850, 23028, 24932, 25782, 25894, 27681]) {
    raidBuffIds.add(id);
  }

  // 3. Gear & enchant procs / on-use effects from db.json.
  // Track item counts per buffId so shared weapon proc IDs label cleanly.
  const gearItemsById = new Map();
  const gearKindById = new Map();
  for (const item of db.items ?? []) {
    for (const eff of item.itemEffects ?? []) {
      if (typeof eff.buffId !== 'number') continue;
      const id = String(eff.buffId);
      if (consumables[id] || raidBuffIds.has(eff.buffId)) continue;
      const kind = eff.onUse ? 'gear-use' : 'gear-proc';
      gearKindById.set(id, gearKindById.get(id) === 'gear-use' ? 'gear-use' : kind);
      const set = gearItemsById.get(id) ?? new Set();
      set.add(item.name);
      gearItemsById.set(id, set);
    }
  }
  const gear = {};
  for (const [id, items] of gearItemsById) {
    const list = [...items].sort();
    gear[id] = {
      kind: gearKindById.get(id),
      item: list.length <= 2 ? list.join(' / ') : `${list[0]} (+${list.length - 1} items)`,
    };
  }
  for (const en of db.enchants ?? []) {
    const isProc = (en.enchantEffects?.length ?? 0) > 0 || en.procKind > 0;
    if (!isProc) continue;
    const ids = new Set();
    if (typeof en.spellId === 'number') ids.add(en.spellId);
    for (const eff of en.enchantEffects ?? []) {
      if (typeof eff.buffId === 'number') ids.add(eff.buffId);
    }
    for (const numId of ids) {
      const id = String(numId);
      if (consumables[id] || raidBuffIds.has(numId)) continue;
      gear[id] = { kind: 'enchant-proc', item: en.name.replace(/^Enchant [^–-]+-\s*/, '') + ' enchant' };
    }
  }

  // 4. Spec rotations from pinned wowsims/forever APLs.
  const specs = {};
  for (const [specKey, cfg] of Object.entries(SPEC_SOURCES)) {
    let parsed = [];
    if (cfg.apl) {
      const raw = await fetchText(cfg.apl);
      parsed = cfg.apl.endsWith('.json') ? parseJsonAplSpells(JSON.parse(raw), spellNameById) : parseSimlSpells(raw);
    }
    const extraSpellSet = new Set((cfg.extras ?? []).flatMap((e) => e.spells));
    const cdSet = new Set([...(cfg.cooldowns ?? []), ...GLOBAL_COOLDOWNS]);
    const core = [];
    const seenCore = new Set();
    const cooldowns = [...(cfg.cooldowns ?? [])];
    const seenCd = new Set(cooldowns);
    for (const name of [...parsed, ...(cfg.extraCore ?? [])]) {
      if (extraSpellSet.has(name) || raidBuffNames.has(name) || CONSUMABLE_NAMES[name] || NON_CORE_UTILITY.has(name)) continue;
      if (cdSet.has(name)) {
        if (!seenCd.has(name)) {
          seenCd.add(name);
          cooldowns.push(name);
        }
        continue;
      }
      if (!seenCore.has(name)) {
        seenCore.add(name);
        core.push(name);
      }
    }
    specs[specKey] = {
      source: {
        label: 'WoWSims Forever',
        url: cfg.url,
        ...(cfg.apl ? { apl: cfg.apl } : {}),
      },
      summary: cfg.summary,
      core,
      cooldowns,
      ownBuffs: cfg.ownBuffs ?? [],
      extras: cfg.extras ?? [],
    };
  }

  // 5. The enemy debuffs a raid is expected to keep up: `var Debuffs` in the simulator's buff manifest. Names come
  // from db.json, and for the few it lacks from the spell store (a spell's id and name only).
  const debuffRows = [...manifestGo.slice(manifestGo.indexOf('var Debuffs')).matchAll(/^\t\tSpellID:\s*(\d+)/gm)].map((m) => Number(m[1]));
  const lacking = debuffRows.filter((id) => !spellNameById.has(id));
  const storeNames = new Map();
  if (lacking.length) {
    const store = await fetchText('sim/core/spelldata/spells_auto_gen.go');
    for (const m of store.matchAll(/\{ID: (\d+), Name: "([^"]+)"/g)) if (lacking.includes(Number(m[1]))) storeNames.set(Number(m[1]), m[2]);
  }
  const raidDebuffs = { ids: [...new Set(debuffRows)].sort((a, b) => a - b), names: [...new Set(debuffRows.map((id) => spellNameById.get(id) ?? storeNames.get(id)).filter(Boolean))].sort() };
  if (!raidDebuffs.ids.length || raidDebuffs.names.length < raidDebuffs.ids.length - 2) throw new Error('the debuff manifest is not the shape this expects');

  const catalog = {
    source: { repo: WOWSIMS_REPO, commit: WOWSIMS_COMMIT },
    consumables: Object.fromEntries(Object.entries(consumables).sort(([a], [b]) => Number(a) - Number(b))),
    consumableNames: CONSUMABLE_NAMES,
    gear: Object.fromEntries(Object.entries(gear).sort(([a], [b]) => Number(a) - Number(b))),
    gearNames: GEAR_NAMES,
    raidBuffs: {
      ids: [...raidBuffIds].sort((a, b) => a - b),
      names: [...raidBuffNames].sort(),
    },
    raidDebuffs,
    external: EXTERNAL_NAMES,
    specs,
  };

  writeFileSync(OUT, JSON.stringify(catalog) + '\n');
  console.log(
    `Wrote ${OUT}: ${Object.keys(catalog.consumables).length} consumables, ${Object.keys(catalog.gear).length} gear procs/uses, ${catalog.raidBuffs.ids.length} raid buff IDs, ${Object.keys(catalog.specs).length} specs.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
