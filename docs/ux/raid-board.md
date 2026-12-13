# One schedule, two ways to build a raid

The test for a member is whether they can find Saturday, answer for the right character, and tell whether to keep that evening free. The test for a raid lead is whether they can try several lineups without telling anyone they lost a spot. A quieter channel is useful even for teams that never curate a roster. Ship those changes separately.

## 1 · Find a night

Keep “Your next raid” first for one-tap answers. Offer calendar and list as alternate views of upcoming nights. On desktop compare weekdays across weeks. On phones read actual titles and times grouped by date. Pick a night to reach its exact signup. Keep called-off dates identifiable. The calendar uses the viewer’s clock. A raid's identity stays tied to its original owner and night key, even across midnight.

## 2 · Clear the channel

Pilot a single edited schedule in one opted-in Discord channel. Show the next two weeks, with a short event name, time, access and either seat gaps or pool size. For a busy weekend, Saturday's two tens and Sunday's twenty each get a separate entry. A member chooses Saturday and answers privately in Discord, with class, role, alt and note still available. Keep a link to the full web calendar. Never require a website visit just to say “in”.

Retain existing posting for other channels. No repeated mention lists or public absence explanations. Allow one deliberate announcement when signups open and existing private reminders for unanswered members. Test discovery with notifications off. A schedule that nobody notices is a failed pilot. Preserve old message interactions during transition and deduplicate reminders by person and night. Reverting the channel setting must preserve all answers.

## 3 · Decide who selects the team

Keep automatic seating as the default for existing and new raids. Explain automatic standby at the point of signup (“Currently on standby based on role space. The raid lead hasn’t benched you.”) only when no officer move applies. Let a lead opt a future night into officer selection before opening signups. Show the selection method and planned publication time before anyone responds. Never silently change a night with responses. Consider team defaults after the pilot.

In officer selection, in and late enter the pool. Maybe stays separate. Show “Signed up as healer · roster pending” everywhere, including bot receipts. Count volunteers once. A flex player offers options, not two people. Never imply a confirmed role gap from an unreviewed pool. Keep officer-only absence data private.

## 4 · Draft, review, publish

Offer a private suggested lineup from the existing role matcher on request, with an empty start also available. Allow assignment by eligible role, group and reserve. Require a disposition for every volunteer before publishing. Warn on vacancies. Preview the names and changes recipients will see. Publishing explicitly confirms the roster for one night. Keep a previous publication visible while officers work on revisions. A later signup waits for review. A withdrawal opens a vacancy and alerts leads without automatically promoting anyone. A role or character change that invalidates a seat requires review.

Start with one roster per night. Two independent ten-player runs drawn from one pool need separate leaders, capacity rules and conflict checks. Save that for a follow-up. Party groups within a raid remain useful today.

## Rollout and stop conditions

1. Compare calendar and list at 320, 390 and desktop. Check keyboard, DST, cancellations, direct links, long titles and concurrent events. Never hide an upcoming night that falls outside the grid horizon.
2. Dry-run the Discord board with mock Discord. Check deleted posts, lost permissions, stale buttons, repeated alarms, channel overrides and failed private messages. Pilot with one guild after approval.
3. Shadow-test a curated night with disposable data. Inspect anonymous, member and bot payloads for draft leaks. Race two officers publishing against a withdrawal. Require a fresh review on conflict. Save publication and a notification queue atomically. Retry only undelivered changes and show failed deliveries to officers. The website remains authoritative.
4. Before expanding, ask players whether they can identify their status and who made the decision. Compare messages per channel per week, unanswered signups by deadline and officer time to finalize against the prior week. Stop expansion for lost responses, wrong-night actions, premature decisions or duplicate notices. Keep already-published decisions intact on rollback.

## Decisions from the review

The [technical review](selection-review.md) found that existing seat and bench moves are public and can trigger immediate messages. The [interactive example](selection.html) simulates both perspectives with local sample data. Its view switch is for testing the wording only. Production must isolate draft data on the server.

| Stage | Member sees | Raid lead sees | Notification |
| --- | --- | --- | --- |
| Collecting | Own answer and total volunteers | Pool by eligible roles | Private signup receipt |
| Editing | Same, or last published assignment | Draft and changes since publication | None |
| Published | Confirmed lineup and own result | Lineup, reserves and failed deliveries | Private result for changed players |
| Late addition | Signed up, awaiting review | New volunteer beside existing lineup | Receipt only |
| Withdrawal | Vacancy, no automatic promotion | Open role and eligible reserves | Alert leads |

For the pilot, keep reserve identities private to the player and officers. Keep the bot's public board aggregate-only. Use separate draft and published records with explicit roles. Never pass private moves to clients, recompute a published lineup from signup order, or infer rejection from a missing decision. The Discord rendering prototype's sample seat and bench flags are stand-ins only. Replace them with the viewer-authorized publication before connecting it to live data. Use the publication number and recipient to deduplicate delivery work. Recheck the current publication before retrying so nobody receives a superseded assignment.
