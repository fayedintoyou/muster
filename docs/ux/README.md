# Lantern Company · Muster design proposals

See the [release notes](release.md) for implemented behavior and rollout checks. The proposals below describe the original design direction.

Open [the interactive study](guild.html) and switch between overview, teams and officer view. The switcher compares roles for design review. Production navigation must respect actual permissions. All names and signups are fictional.

## 1 · A home for returning members

Use the top of Raids as the overview first. Keep the existing tab count and avoid a second calendar. A Discord raid link still opens its exact night. Returning from Discord account linking still restores the original task. An empty hub still starts with availability.

For a recognized raider, lead with the next raid they have answered or are eligible for. Show their answer and seat independently. “In · standby” must remain distinct from “In · seated”. Put the existing RSVP control directly underneath, followed by changes, other upcoming nights and a calendar disclosure. Keep moved and canceled notices visible for people affected. If there is no next raid, offer teams and availability without an empty calendar.

Visitors to an established guild should see a way to browse its teams before being asked for hours. Use only the information already available to that viewer. Keep the full availability editor one tap away.

## 2 · [Team discovery](teams.md)

Ship schedule and composition summaries first. Then add officer-declared recruiting and contact. The prototype shows that later state. A member should be able to find a Thursday healer spot and explain whether it's permanent without opening any roster.

## 3 · [Officer readiness](officers.md)

Start with date counts, dated gaps and manual review of existing standby players. Reuse current seating and Discord behavior. Defer new offers and reminders until deduplication, permissions, consent and stale offers are tested. An officer should be able to find a possible healer without mistaking usual availability for consent.

## Visual direction and validation

Keep Fraunces, the night palette and amber controls. Use the illuminated skyline only in the guild header. Lift working surfaces slightly and reserve the brightest details for next actions. Keep counts in text alongside the segmented capacity indicator. For long names or narrow screens, let text wrap and fade the artwork.

Test with members and officers on the same seeded guild. Ask a member to find their next seat, a new healer to compare teams, and an officer to identify both missing roles. Record wrong interpretations, taps and time before and after. Check 320px, 390px, desktop, keyboard, zoom, a 40-player roster and a local date rollover. The prototype demonstrates hierarchy only. Production RSVP, permissions and messages require separate app tests.

See the [independent mobile and accessibility review](review.md). Address narrow tab overflow and keyboard focus before expanding navigation.
