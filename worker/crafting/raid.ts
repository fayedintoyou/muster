import type { Character } from '../../src/core/crafting/types';
import type { Raid } from '../../src/core/crafting/raids';
import { POLL_RAID } from '../../src/core/signup';
import { ID_PATTERN, TEAM_ID } from '../crypto';
import { RECIPES } from '../../src/core/crafting/recipes';
import { reagentText, makesCount } from '../../src/core/crafting/crafting';
import { professionName } from '../../src/core/crafting/professions';
import { whoCan } from '../../src/core/crafting/whocan';
import { buttons, type Button } from './discord';

// /craft raid: what a raid needs from the guild's crafters, for this many raiders, who can make each, and
// buttons to ask for it. The headcount comes from a hub when one is linked, or connected to the channel.

const byName = new Map(RECIPES.map((r) => [r.name, r]));

export interface Hub {
  name: string;
  /** How many raiders this prep is for: that night's people who are in, or the hub's people. Never more than the raid holds. */
  people: number;
}

export interface HubLink {
  id: string;
  /** Set only by a link that names a night, like the ones muster's own cards carry: `/e/<id>?raid=<owner>&night=<night>`. */
  night?: { owner: string; night: string };
}

/** A hub's address as someone pastes it: the whole link, `/e/<id>`, or just the id. */
export function parseHubLink(text: string): HubLink | undefined {
  const link = text.trim();
  let path = link;
  let params = new URLSearchParams();
  try {
    const url = new URL(link);
    path = url.pathname;
    params = url.searchParams;
  } catch {
    const q = link.indexOf('?');
    if (q >= 0) {
      path = link.slice(0, q);
      params = new URLSearchParams(link.slice(q + 1));
    }
  }
  const id = /(?:^|\/e\/)([^/]+)\/?$/.exec(path)?.[1];
  if (!id || !ID_PATTERN.test(id)) return undefined;
  const owner = params.get('raid');
  const night = params.get('night');
  const named = owner && night && (owner === POLL_RAID || TEAM_ID.test(owner)) && /^\d{4}-\d{2}-\d{2}$/.test(night);
  return { id, ...(named ? { night: { owner, night } } : {}) };
}

/** A hub's name and headcount, read straight from its object (no fetch: both are in this Worker). */
export async function readHub(env: Env, link: HubLink, raid: Raid): Promise<Hub | { error: string }> {
  try {
    const hub = await env.POLLS.getByName(link.id).headcount(link.night?.owner ?? null, link.night?.night ?? null);
    if (!hub) return { error: 'muster doesn’t have that hub. Check the link.' };
    // A night nobody is in yet counts the hub's people, rather than a prep for none.
    return { name: hub.title, people: Math.min(raid.size, hub.coming || hub.people) };
  } catch {
    return { error: 'muster didn’t answer. Try again in a moment, or give `raiders:` instead.' };
  }
}

export function raidPrep(raid: Raid, characters: Character[], heads: number, from?: Hub) {
  const source = from ? `${heads} signed up on “${from.name}”` : `${heads} raiders`;
  const lines = [`**${raid.name} prep** · ${source}`];
  const asks: Button[] = [];
  for (const need of raid.needs) {
    const r = byName.get(need.recipe);
    if (!r) continue;
    const quantity = Math.ceil(need.each * heads);
    const crafters = whoCan(r, characters).crafters;
    const takes = reagentText(r, Math.ceil(quantity / makesCount(r)));
    const who = crafters.length
      ? `${[...new Set(crafters.map((c) => c.name))].slice(0, 4).join(', ')} can make it`
      : `**nobody can make it yet** (${professionName(r.prof)} ${r.skill}, ${r.learned === 'trainer' ? 'trainer' : r.learned === 'specialty' ? `${r.spec} trainer` : 'needs the recipe'})`;
    lines.push(`- **${r.name}** × ${quantity} · ${who}${takes ? `\n  Takes ${takes}` : ''}`);
    if (crafters.length && asks.length < 5) {
      asks.push({ id: `craft:prep:${r.id}:${quantity}`, label: `Ask for ${quantity} × ${r.name}`.slice(0, 80), style: 'secondary' });
    }
  }
  const gaps = raid.gear.map((name) => byName.get(name)).filter((r) => r && !whoCan(r, characters).crafters.length);
  if (gaps.length) {
    lines.push(`Resistance gear nobody can make yet: ${gaps.map((r) => `${r!.name} (${professionName(r!.prof)} ${r!.skill})`).join(', ')}.`);
  }
  if (asks.length) lines.push('Press a button to post a request for it.');
  return { content: lines.join('\n'), components: buttons(asks) };
}
