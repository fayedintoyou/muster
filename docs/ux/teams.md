# Teams · Find a regular group or fill in once

A member should be able to compare schedules and role needs without opening any rosters. Keep the same summary for officers, with roster editing available underneath. Keep subgroups attached to their parent so a split run doesn't look like another independent team.

## Example at 390px

    Ember Hall
    Thursdays · 8–11 pm Eastern
    7–10 pm Central server time

    Regular roster · 9 of 10
    2/2 tanks   2/3 healers   5/5 DPS
    Recruiting 1 healer · ask Rowan

    Thu Dec 17 · 8 of 10 seated
    Needs 1 healer and 1 DPS
    [ view raid ]

    ▸ roster (9)

The recruiting line illustrates a future officer declaration. One regular DPS is out this week. Filling that night's DPS seat does not grant team membership. A team may be recruiting even when this week is full.

## First release with existing data

- Promote the viewer's local weekday and range from the linked raid in TeamsPanel. Keep server time secondary, including its day if different. Use the existing conversion and slot keys. Show one-off dates separately. Show “schedule pending” when there's no recurring run. List multiple recurring nights before the roster.
- Show members of the parent roster first when building a sub-group. Search stays within that roster until the organizer chooses **include whole guild**. Count members shared with sub-groups once and identify additions that come only through sub-groups.
- The flex button and dragging between role columns select a spec for this team's regular roster only. A parent counts the same person using its own choice or the player's profile default. Other teams, profile spec order and dated sign-ups stay independent.
- Use seatsFor and primaryRole for the regular composition. Count each character once, label flex separately and omit quotas for unconstrained teams. A shortfall describes composition only. Never infer recruitment, contact details or acceptance from counts or Discord linkage.
- Use nightsOf, eventKey and the actual roster for the next active date. Use the same needs text as Raids. Show “team only” to outsiders on restricted runs. Open the exact eligible occurrence for RSVP, preserving the sign-in flow. Skip canceled dates.
- Match marks against every slot of the run. Show “fits your hours” only with full coverage. Distinguish conditional availability, partial overlap and unknown hours. Name an eligible alt separately. Never turn availability into a signup. Keep the initial order stable.
- Keep roles, specs and names in a disclosure. Members without answers can browse before entering their class or hours.

## Later release with officer input

Store recruitment status, wanted roles, a short note and optional guild contact per team. Validate edits in the Worker using existing officer permissions. Default to undeclared and omit the recruiting claim. Allow “substitutes welcome” and “closed”. Provide a recruiting filter only once declarations exist. Keep interest requests separate from raid signups.

## Acceptance checks

1. A 2/2/5 roster against a 2/3/5 target reports 2 of 3 healers. With no declaration the word “recruiting” never appears.
2. A regular DPS marks out. Only the dated need changes. A flex player cannot cover two seats.
3. Check Thursday 8–11 pm Eastern in Central and Berlin, including the weeks their clocks change on different dates. Verify the local day after midnight.
4. Check unscheduled, skipped, multiple, unrestricted-size and team-only runs. No ineligible signup is offered.
5. Test a new visitor, a main with an eligible alt and a member free for two of three hours.
6. At 320 and 390px compare two schedules with all rosters folded. Check keyboard disclosure, focus after returning from Raids and the existing type audit.
