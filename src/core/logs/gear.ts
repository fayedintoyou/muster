// Forever's rankings use a positional gear array. Summary carries explicit slots.
// Keep only the choices we compare, never raw combatant info.
export const categories = {
  main: 'Main-hand buff',
  off: 'Off-hand buff',
  enchant: 'Main-hand enchant',
  offEnchant: 'Off-hand enchant',
  weapon: 'Main-hand weapon',
  pairs: 'Trinket combinations',
  trinkets: 'Individual trinkets',
};
export type Category = keyof typeof categories;
export type Choices = Record<Exclude<Category, 'pairs'>, string[]>;
export interface GearAnswer {
  status: 'ready';
  player: Choices | null;
  ranked: Choices[];
  total: number;
  fetched: number;
}
export interface GearPage {
  ranked: Choices[];
  total: number;
  more: boolean;
}
export const unrecorded = 'No effect recorded';
const effects: Record<string, string> = {
  34: 'Counterweight +3% Attack Speed',
  7662: '+65 Spell Power',
  1890: 'Spirit +9',
  25: 'Shadow Oil',
  26: 'Frost Oil',
  1643: 'Sharpened +8',
  1703: 'Weighted +8',
  2506: 'Critical +2%',
  2625: 'Lesser Mana Oil',
  2626: 'Lesser Wizard Oil',
  2627: 'Wizard Oil',
  1900: 'Crusader',
  2504: 'Spell Power +30',
  2618: 'Agility +15',
  2646: 'Agility +25',
  8217: 'Revelation',
  8216: 'Insight',
  8721: 'Recovery',
  1886: 'Stamina +9',
  907: 'Spirit +7',
  7661: '+6 Intellect and +5 Spirit',
  1704: 'Thorium Spike (20-30)',
  43: 'Iron Spike (8-12)',
};
type Item = { id: number; name?: string; slot?: number; temporaryEnchant?: string | number; permanentEnchant?: string | number };
function effect(g: Item, key: 'temporaryEnchant' | 'permanentEnchant') {
  const id = Number(g[key] ?? 0);
  return id ? (effects[id] ?? 'Effect #' + id) : unrecorded;
}
function item(g: Item) {
  return g.name && g.name !== 'Unknown Item' ? g.name : 'Item #' + g.id;
}
export function choices(raw: unknown, summary = false): Choices | null {
  if (!Array.isArray(raw) || (!summary && raw.length < 17)) return null;
  const slot = (n: number): Item | undefined => (summary ? raw.find((g) => g?.slot === n) : raw[n]);
  const main = slot(15),
    off = slot(16);
  if (!main || !(main.id > 0)) return null;
  const trinkets = [slot(12), slot(13)].flatMap((g) => (g && g.id > 0 ? [item(g)] : []));
  return {
    main: [effect(main, 'temporaryEnchant')],
    off: off && off.id > 0 ? [effect(off, 'temporaryEnchant')] : [],
    enchant: [effect(main, 'permanentEnchant')],
    offEnchant: off && off.id > 0 ? [effect(off, 'permanentEnchant')] : [],
    weapon: [item(main)],
    trinkets,
  };
}
export function usage(data: GearAnswer, key: Category) {
  const counts = new Map<string, number>();
  const select = (p: Choices) =>
    key === 'pairs' ? (p.trinkets.length === 2 ? [[...p.trinkets].sort().join(' + ')] : []) : [...new Set(p[key])];
  const own = data.player ? select(data.player) : [];
  const sample = data.ranked.map(select).filter((items) => items.length);
  for (const row of sample) for (const name of row) counts.set(name, (counts.get(name) ?? 0) + 1);
  for (const name of own) if (!counts.has(name)) counts.set(name, 0);
  return {
    size: sample.length,
    own,
    rows: [...counts]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count, mine: own.includes(name) })),
  };
}
