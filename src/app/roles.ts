import type { Person } from '../core/types';
import { ROLES, rolesFor } from '../core/classes';

// How a team card sorts people into Tanks / Healers / DPS.

export const ROLE_TITLES: Record<string, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS', other: 'Unassigned role' };

/** Primary role for grouping a roster into Tanks / Healers / DPS columns without duplicating flex players. */
export function primaryRole(p: Pick<Person, 'cls' | 'specs' | 'roles'>): string {
  if (p.cls && p.specs.length > 0) {
    const first = rolesFor(p.cls, [p.specs[0]]);
    if (first[0]) return first[0];
  }
  for (const r of ROLES) if (p.roles.includes(r)) return r;
  if (p.cls) return rolesFor(p.cls, p.specs)[0] ?? 'dps';
  return 'other';
}

/** Secondary roles a player can flex into beyond their primary column. */
export function flexRoles(p: Pick<Person, 'cls' | 'specs' | 'roles'>, primary: string): string[] {
  const all = p.cls && p.specs.length > 0 ? rolesFor(p.cls, p.specs) : p.roles;
  return ROLES.filter((r) => r !== primary && all.includes(r));
}
