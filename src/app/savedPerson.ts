import type { Person, PollState } from '../core/types';

/** What the Worker answers a save with: the person as stored, and the hub's version with that save in it. */
export type Saved = { person: Person; version: number };

/**
 * Puts a saved person on the page. Replies can land out of order, so one the page has already read past
 * (`seen` is the hub version it holds) changes nothing, and one older than the row here doesn't replace it.
 * Marks come only from a save of times (`times`), which are sent one at a time, so the last reply has the newest.
 */
export function withSaved(state: PollState, seen: number | undefined, { person, version }: Saved, times = false): PollState {
  if (seen !== undefined && version <= seen) return state;
  return {
    ...state,
    people: state.people.map((p) =>
      p.id === person.id ? { ...(person.updated < p.updated ? p : person), marks: times ? person.marks : p.marks } : p),
  };
}
