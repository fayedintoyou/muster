// The hand-kept notes on what a boss's abilities ask of a raid (`encounters.json`), and how a log's ability is
// matched to one. Pure: no React, DOM or Worker APIs. A note says only what a named guide states, for an ability
// spelled as the log spells it; an ability without a note is shown without a kind (docs/logs-deeper.md).

import raw from './encounters.json' with { type: 'json' };
import type { MechanicNote } from './raid.ts';

// The keys are Warcraft Logs' own encounter ids, read from `worldData.zone(id).encounters` for zones 3001 to 3003.
export interface EncounterNotes {
  name: string;
  /** The guides the notes were read from, linked on the page. */
  sources: { label: string; url: string }[];
  mechanics: MechanicNote[];
}

const NOTES = raw as unknown as Record<string, EncounterNotes>;

/** The notes for a Warcraft Logs encounter id, or none (the whole raid view still works without them). */
export function encounterNotes(encounter: number): EncounterNotes | undefined {
  return NOTES[String(encounter)];
}

/** Every encounter id that has notes, for the checks on the file. */
export const NOTED_ENCOUNTERS: readonly number[] = Object.keys(NOTES).map(Number);

/** The note for an ability by its exact name in the log, or by one of its spell ids. */
export function noteFor(notes: EncounterNotes | undefined, ability: string, id?: number): MechanicNote | undefined {
  return notes?.mechanics.find((m) => m.ability === ability || (id !== undefined && m.ids?.includes(id)));
}
