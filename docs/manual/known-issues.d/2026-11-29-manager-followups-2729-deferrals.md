## 2026-11-29 — Today manager follow-up queue (#2729): deferred review items

**Severity:** LOW–MED. **Area:** Today follow-up queue, quote callbacks (`QuickTaskModal`, `SalesFollowUps`, `CallbackAssignmentModal`). **Status:** OPEN.
**Owner:** whoever next works the Today follow-up queue. **Tracked:** #2729 (merged into staging), "Follow-ups" section.

None of these loses money, stock or data. Most need two people acting on the same callback at once, or a page left open overnight.

- **MED: two callbacks for one quote.** A rep and an admin who both open the callback form for the same quote can each save one. Both show on Team Board and either can be completed.
- **MED: a callback for a deleted quote.** A callback can still save for a quote deleted while the form was open. Its quote link shows the normal not-found page.
- **MED: a stale Team Board edit can undo a reassignment.** A Team Board edit made from an old copy can restore the old assignee after a Today reassignment. Closing it needs a version check on team tasks, which is a wider Team Board change.
- **MED: a deactivated assignee.** A rep deactivated while the form is open can still be saved as the assignee. An admin sees the task on Team Board and reassigns it.
- **MED: paging can skip a callback.** If another callback is completed between pages, one can be skipped. It shows on refresh.
- **MED: no rollover at Chicago midnight.** Needs attention does not update at midnight without a refresh. Any refresh or navigation updates it.
- **MED: save does not recheck the quote.** Save does not recheck that the quote still needs a callback. The task stays harmless and the rep can complete it.
- **MED: an assignee without quote access.** The form can offer an assignee whose Quotes page is turned off. An admin reassigns it from Today.
- **LOW: Close during a slow save.** Close looks enabled during a slow save but does nothing.
- **LOW: no farm or quote label.** The form shows "Quote" without the farm or quote number. The quote link on the saved task shows which quote it is.
