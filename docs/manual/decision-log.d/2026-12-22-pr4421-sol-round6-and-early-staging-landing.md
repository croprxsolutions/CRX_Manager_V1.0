## 2026-12-22 - PR #4421: Sol round 6, and the dispatch screens may land in staging before production has the database change

**Decision (Mason, 2026-12-22, in chat: "Yes, merge early" and "Yes, run round 6").** Run a sixth Sol review of #4421. If it is clean and the other gates pass, land the screens in staging now, although the database change from #4327 (`20270430110100` and `20270430110200`) is in staging only.

**Why:** both halves can be tested together on staging and go out in one release. Round 5 was clean; the review is needed again because the branch took in newer staging code and a wording fix.

**What this forbids/implies:** the release applies both database changes to production before the screens go live. If they are pulled from the release, #4421 must be pulled from it too; without them a rep would be refused after continuing past the license warning. If round 6 finds a serious problem, stop and tell Mason. This covers #4421 only.

**Decision (Mason, 2026-12-22, in chat: "Fix and run round 7").** Round 6 found two serious problems on Job Detail. Fix both and run Sol again. If it finds another serious problem in the same save step, bring Mason a simpler design instead of another patch.

**What happened next:** #4421 landed in staging at `d6759b5c57`, the version round 6 had blocked, before the fixes were pushed. The fixes follow in their own PR. No release may carry #4421 to production without them.
