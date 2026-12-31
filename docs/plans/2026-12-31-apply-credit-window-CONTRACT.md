# Apply Credit window stays with its own invoice: behavior contract

Read at `origin/Dev` 27b129c6d3 (2026-12-31). Issues #4342 and the first item of #4311. Screen only: no database change.

## 1. Outcome and authority

- **Result:** the Apply Credit window on the invoice page always belongs to the invoice on screen, and a credit whose reply was lost
  can be finished after a page reload without being applied a second time.
- **Who may act:** unchanged. The server (`apply_credit_memo_to_invoice`) allows an admin, or a sales rep on their own invoice and
  credit memo. Office, drivers and applicators have no Apply Credit button and are refused by the server.
- **Files:** `src/pages/InvoiceDetail.tsx`, `src/lib/creditApplyRetry.ts`, tests, one walkthrough spec. It reuses `src/lib/pendingRetry.ts` (the kept-request
  helper the dispatch board and quotes use). No new table, function, flag or storage format.

## 2. State and failure

- **What is kept:** before a send, the browser tab stores the retry key and the exact request (person, credit memo, invoice, cents),
  under that person and that invoice. If the tab cannot store it or read it, nothing is sent and the screen says why.
- **When it is dropped:** the server confirms the credit; or the server definitively refuses the first send; or it refuses a retry
  for a reason it checks only after looking for the saved result (amount, status, customer, closed month), which proves the first send saved nothing. The window then closes, so opening it again reads the current memos.
- **Any other refused retry keeps it.** Sign-in, role and owner are checked before the saved result, so they say nothing about the first
  send. The person signs in again, or whoever may act on the invoice sees its real balance.
- **After a reload, or on coming back to the invoice:** opening Apply Credit shows the kept memo and amount, locked, without reading the
  memo list first. Apply Credit first reads the credits the database holds for the invoice
  (`credit_memo_applications`, readable by admin, rep and Office). If this credit is there, it is confirmed and nothing is sent. If not, the
  kept request goes out with the kept key, so it is applied once. If the list cannot be read, nothing is sent and the request stays.
- **Older than 12 hours, or unreadable:** the server keeps a saved result for 24 hours; half of that leaves room for a computer clock
  that was set back. The request is never sent again. The window reloads the invoice, lists the credits the database holds
  for it, and only then offers "I checked, start over". That button appears only here. Age is checked again at the click.
- **Moving to another invoice, or another person signing in,** closes the window and clears its list, choice, amount, warning and busy state.
- **Late memo list or list error:** ignored unless it belongs to the latest opening on this visit.
- **Late reply:** a reply for invoice A while B is on screen never closes, unlocks, reloads or changes B. It settles A's kept request by
  its key, and tells the same signed-in person by invoice number. If A is on screen again, A is refreshed.
- **One send at a time per person and invoice,** checked before the first await, so a double click sends once. While A's send is waiting, A's window does not reopen.
- **A credit that paid the invoice off:** Apply Credit is no longer offered, and the invoice shows it as paid. The kept entry is unused.
- **Limits:** the kept request lives in one browser tab, as for the dispatch board, quotes and other kept requests. A second tab, another
  computer or a closed tab does not know about it; the invoice there shows the server's current balance.
- **Undo:** unchanged (`reverse_credit_memo_application`). A retry that finds the credit applied and then undone says so and sends nothing.

## 3. Delivery

One screen PR into `Dev`. Nothing depends on a migration. Rollback is a revert; a kept entry left in a tab is then unread, so the older screen could
apply a credit again after a lost reply and a reload, as it can today.

## 4. Proof cases

Screen tests in `InvoiceDetail.applyCredit.test.tsx`, first seen failing on the earlier code:

1. When the memo list (or its error) for A arrives after moving to B, then no window opens on B and nothing is said.
2. When a reply is lost, the page is reloaded and the credit is applied again, then the whole request is identical, and the inputs were locked. When the database already holds the credit, then nothing is sent.
3. When A's reply arrives while B's window is open, then B's window and amount stay, and the message names A.
4. When a kept request is too old, even in a window left open, then it is not sent; starting over opens a normal form with a new key.
5. When a retry is refused before the saved result is looked up, then the request stays; when refused after it, or on a first send, then the next send has a new key.
6. When the tab cannot store the request, then nothing is sent; when the kept entry is unreadable, then the window asks for a check.
7. When a request is kept for another person or another invoice, then this window does not use it.
8. When Apply Credit is clicked twice, or the person leaves and returns during a send, then one request is sent.

In the running app (`scripts/local-app/e2e/apply-credit-lost-reply.spec.ts`): an admin and a sales rep each lose a reply after the database
saved it, reload and retry, and the database holds one application; a late list opens nothing on the next invoice; Office has no
Apply Credit and a direct request is refused with nothing written.

## Open business decisions

None.

## Challenge

Astra `gpt-6.3-astra` high, 2026-12-31: 49 findings on the first draft.
- **Fixed:** 2, 3, 9 (start over was offered after any refused retry; now only when a retry is impossible); 4, 5 (12 hours, not 24); 11 (note wording);
  13 to 19, 22, 23 (one opening counter, one send per window, settle by key, loaded invoice must match); 25; 26 to 28, 31, 32 (non-deleting
  reads, matching clears, the send time never rewritten); 39, 40 (kept request shown without the memo list or an invented balance).
- **Settled by evidence:** 1 (a paid invoice shows its own state; a second credit is impossible); 6, 42, 43 (receipt and application commit
  together under the key's lock, and each key is new; an empty result keeps the request); 7, 8, 12 (starting over is a deliberate act after a check); 10 (a failed
  refresh shows the page's load error, not the old invoice); 21, 44, 45 (the server refuses and is unchanged); 36 to 38 (unchanged rules, run as each role in the app); 46 (above).
- **Kept as is:** 20 (the refresh after a credit is today's), 24 (a hung send ends with a
  reload, now safe), 29 and 30 (an extra kept entry only repeats the same request), 33 (a copied tab holds the same key), 34, 35, 41, 47 (same-tab limit above), 48 (cases added above), 49 (partly taken).
- **Added after review:** a retry reads the credits the database holds before it sends, and the manual check lists them (findings 2, 5, 7, 46).
