## 2026-12-25 — v0.6.0: release apply reviews report three accepted known issues as tracked MEDs

**Decision (Mason, 2026-12-28, Slack DM):** "*Three rare findings (#4368, #4487, #4350):* OK to list them as known issues and fix them in the next release."

**Taha (2026-12-28, chat):** "yes to all". The question asked to accept these three known issues for v0.6.0 by number (#4368, #4487 and #4350), and also about sending messages.

**Correction for #4487 only (2026-12-28):** both answers above were given to a description that said none of the three could write a wrong acreage figure. That was wrong for #4487: the one waiting change can carry the ticket's acres, customer or field, and so reach a later spray record, order or invoice.

**Mason, on the corrected description (Slack DM, 2026-12-28):** "Yes I am ok with still releasing , thank you". The question: "Are you OK to release on Tuesday with this as a known issue, and fix it in the next release? Your review rules never let a finding that can change a money or acreage figure through, so this would be a one-time exception for this one finding, in v0.6.0 only."

**Taha, on the corrected description (chat, 2026-12-28):** "yes go ahead". The question: "Do you accept the blend ticket issue (#4487) for v0.6.0, knowing it could affect a later spray record, order or invoice, and should I send card #299 to Mason now?"

**Delete, found later (2026-12-28):** neither answer above was asked about this. A Delete from the Blend Tickets page that was already waiting when access was taken away can also still go through, and it hides the ticket.

ANSWER ON DELETE: PENDING (not accepted by anyone yet; this change is not pushed until this line holds the answer)

**Why:** an early run of the release's two apply reviewers on staging `f34cf913a` (2026-12-25) reported one HIGH in each of three v0.6.0 migrations. By reading the code, no app screen can cause #4368 or #4350, and for #4487 the only way in from a screen is Delete on the Blend Tickets page; changing acres, customer or field this way takes a request made outside the app's screens. #4368 and #4350 write no wrong money, stock, quantity or acreage figure (#4350 could attach label values and an EPA number to the wrong job or product, and only the database owner can do it). #4487 can, through one change that was already waiting when access was taken away; the next change is refused, a billed or filed ticket stays locked, and the migration is stricter than the rule it replaces. The files are already on staging, so they cannot be edited, and the apply gate accepts only a CLEAN report.

**What this implies:** the two apply reviewer charters list the three defects by object and file, for these three migrations only; the reviewer must first confirm from its own packet that it has the exact file (by SHA-256), that the packet holds v0.6.0's first file and ends with its last one, and that the file is not recorded as applied live. If any of that cannot be confirmed, the finding keeps its real severity, and a file moved into a hotfix never qualifies. Then a matching finding is MED tagged KNOWN-ISSUE and tracked in `docs/manual/known-issues.d/2026-12-25-v060-accepted-release-review-findings.md`. This is the route v0.5.0 used (#4146). Every other finding keeps its severity, and one that can write or keep a wrong money, stock, quantity or acreage figure is never covered, with a one-time exception for v0.6.0 only: that one waiting change in #4487. The list is emptied when v0.6.0 ships, and the three fixes go into the next release.
