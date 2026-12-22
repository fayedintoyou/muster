import { useState } from 'react';
import type { Person } from '../core/types';
import { rolesFor } from '../core/classes';
import { weekdayName } from '../core/format';
import { teamMembers } from '../core/team';
import { hoursFit, primaryRole } from '../core/teamview';
import { localTime } from '../core/time';
import { ClassPicker } from './ClassPicker';
import { type Board, Who, aRole } from './Roster';
import { Fold, Sheet } from './Sheet';

/** Who could take an open seat on a team: free on its night first, then whoever would have to switch or move. */
export function SeatSheet({ board, team: teamId, role, onClose }: { board: Board; team: string; role: string; onClose: () => void }) {
  const { state, poll, zone } = board;
  const team = state.teams.find((t) => t.id === teamId)!;
  const family = board.top(teamId);
  const run = board.runs(teamId)[0];
  const night = run?.next ? `${weekdayName(localTime(run.next.start, zone).weekday, 'long')}s` : '';
  const here = new Map(board.members(teamId).map((p) => [p.id, p]));
  const inFamily = new Set(teamMembers(state.teams.find((t) => t.id === family)!, state.teams));
  const plays = (p: Person) => p.specs.find((s) => rolesFor(p.cls, [s]).includes(role));
  const can = state.people.filter((p) => plays(p) && !(here.has(p.id) && primaryRole(here.get(p.id)!) === role));
  const fit = (p: Person) => (run ? hoursFit(p.marks, run.run.raid, run.next, poll).kind : 'free');
  // Already on another team: worth knowing before they're added to this one too.
  const other = (p: Person) => state.teams.find((t) => !t.parent && teamMembers(t, state.teams).includes(p.id))?.name ?? 'add';
  const groups: [string, Person[], (p: Person) => string][] = [
    [run ? `Free ${night}` : 'Not on this team', can.filter((p) => !inFamily.has(p.id) && fit(p) === 'free'), other],
    ['Free if needed', can.filter((p) => !inFamily.has(p.id) && fit(p) === 'if needed'), other],
    ['On the team, could switch', can.filter((p) => here.has(p.id)), (p) => `from ${primaryRole(here.get(p.id)!)}`],
    [`Already on ${state.teams.find((t) => t.id === family)!.name}`, can.filter((p) => !here.has(p.id) && inFamily.has(p.id)), (p) => state.teams.find((t) => t.id === board.place(p.id, family))?.name ?? 'move'],
    ['Not free then', can.filter((p) => !inFamily.has(p.id) && !['free', 'if needed'].includes(fit(p))), (p) => ({ unknown: 'no hours yet', partial: 'free for part of it' }[fit(p) as string] ?? 'busy')],
  ];
  const [cls, setCls] = useState('');
  const [specs, setSpecs] = useState<string[]>([]);
  const held = (team.spots ?? []).filter((s) => s.role === role);
  // Compared with the held seats this page saw, so another officer's aren't lost.
  const saveSpots = (spots: typeof held, said: string) => board.change(family, {}, said, { [teamId]: { was: team.spots ?? [], now: spots } });
  return (
    <Sheet title={`Add ${aRole(role)}`} sub={`${team.name}${night && `, ${night}`}`} onClose={onClose}>
      {groups.filter((g) => g[1].length > 0).map(([label, list, word]) => (
        <section key={label} className="pick">
          <h3>{label}</h3>
          <ul>
            {list.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="seat-row"
                  onClick={() => {
                    onClose();
                    void board.join(p, teamId, role);
                  }}
                >
                  <Who p={p} />
                  <span className="muted seat-spec">{plays(p)}</span>
                  <span className="seat-note">{word(p)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {groups.every((g) => g[1].length === 0) && <p>Nobody else in the guild plays {role}.</p>}
      <Fold label="Hold it for someone who isn’t here yet" value={held.length ? `${held.length} held` : ''}>
        <ClassPicker classes={poll.classes} cls={cls} specs={specs} role={role} idPrefix={`hold-${teamId}`} onChange={(c, s) => { setCls(c); setSpecs(s); }} />
        <div className="button-row">
          <button type="button" className="button small" onClick={() => void saveSpots([...(team.spots ?? []), { id: Math.random().toString(36).slice(2, 10), role, cls, specs }], `Holding a seat for ${aRole(role)}`).then(onClose)}>
            hold the seat
          </button>
          {held.length > 0 && (
            <button type="button" className="text-button" onClick={() => void saveSpots((team.spots ?? []).filter((s) => s !== held[0]), 'Let the seat go').then(onClose)}>
              stop holding one
            </button>
          )}
        </div>
      </Fold>
    </Sheet>
  );
}
