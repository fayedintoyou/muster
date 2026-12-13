# Guild experience release

## What changes for players

Opening an established guild as a visitor starts on Teams. Teams with an active recruiting declaration come first for visitors. Members with a schedule start on Raids. A hub without teams or scheduled raids keeps its availability-first flow. Discord raid links and explicit view links take precedence.

A team shows its weekly schedule in local time, the server time where different, regular composition, any published recruiting details and the next active night. Names are folded. The role filter uses an officer's declaration when one exists. Otherwise it uses shortages in the regular lineup. Only an explicit declaration counts as recruiting. The hours filter requires full availability for at least one weekly run. Partial and conditional fits are described separately.

The agenda distinguishes an RSVP from a seat. Opening a date shows its roster. Joining from that roster returns to the selected date. It takes a separate action to sign up. The calendar remembers whether it was open.

## What changes for officers

- Under Teams, choose recruiting to publish roles, a note and a guild contact. These fields are visible to anyone with the guild link. Choose “not said” to remove the listing or “closed” to say the team is not recruiting. Neither affects who may RSVP. The team-only setting controls that.
- Open an upcoming raid to see the short roles. For open raids, guild members outside the regular team can appear as potential substitutes. A signed-up character takes priority over the player's usual choice. Players committed to an overlapping run are excluded. A dated absence takes an unanswered player out of the suggestions.
- Undoing a bench restores ordinary signup priority. Existing manual seat and bench controls remain available. The release adds no automatic invitations, direct messages or changes to scheduled Discord delivery.
- Organizer has section shortcuts, people search and filters. Private links and officer management remain restricted to the maker.

## Release and rollback

This change adds an optional recruiting record on each team. Existing data requires no conversion. The Worker accepts organizer-authorized PUT and DELETE on the team recruit endpoint. No new bindings, secrets, Durable Object classes or scheduled jobs are needed. Deploy the built assets and Worker together. Existing slot keys, night keys and permission checks remain in use.

If a regression affects scheduling or permissions, roll back the Worker and assets together to the prior deployment. Older clients ignore the optional field. Avoid editing team metadata from a rolled-back version until its behavior has been verified. Do not reset the guild store.

## Verification

Run `npm test`, `npm run typecheck` and `npm run test:e2e` in sequence. Use the fictional Lantern Company fixture for checks. Inspect visitor team cards, the full and short raid layouts, the mobile recruiting form and organizer controls. Verify a visitor can browse but cannot publish, a team-only raid blocks outsiders, and a returning member can distinguish standby from a seat. Confirm Discord links still reach a selected night.

The [design study](guild.html), [team proposal](teams.md), [officer proposal](officers.md) and [initial review](review.md) record the design process. Ideas such as private seat offers, an interest inbox and new reminder workflows remain proposals.
