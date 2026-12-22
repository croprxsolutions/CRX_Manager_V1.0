# Receiving quantity re-entry

Issues #4180 and #4181. Applies the settled ordered-quantity rule
(`2026-12-20-po-incomplete-quantity-CONTRACT.md`) to the two receiving forms. Screen only: no database change.

## Facts (read at origin/staging, 2026-12-21)

- A browser number box keeps unfinished text such as `2e` while reporting an empty value. Returning and typing `5` makes `2e5`,
  a complete number worth 200,000. Receive Items (`src/pages/PurchaseOrderDetail.tsx`) and Quick Receive
  (`src/components/receiving/QuickReceivePanel.tsx`) both use such a box and neither clears it on leaving.
- Both forms refuse to continue while the box itself is unfinished. Receive Items skips a line whose quantity is empty or zero and
  has no receipt details. Quick Receive skips only an untouched row; a chosen product with an empty or zero quantity is refused.
  So clearing the text alone would turn today's refusal into a silent skip of that Receive Items line or untouched Quick Receive row.
- Quantity limits, whole-item checks, the over-receive rule, the Short balance check, retry keys and all stock writes are on the
  existing paths and stay as they are.

## Behavior contract

1. Leaving an unfinished quantity clears the unfinished text, so the next number typed stands alone. A complete number is untouched.
2. The cleared box stays marked unfinished, with a red outline, until staff type in it again. The hint shows
   while the box is not being edited, as on New PO. While any box is marked, Review
   (Receive Items) and matching (Quick Receive) are refused and the message names the product or line. Nothing is sent.
3. Any typing clears the mark, and a second unfinished entry marks it again. After that each form keeps its own rule for zero and
   empty: Receive Items skips a line with no receipt details, Quick Receive asks for a quantity above zero or removal. Removing one
   Quick Receive row never moves a mark to another row. Changing the product keeps the mark. The earlier quantity never comes back.
4. A complete number in scientific notation stays accepted, as in the ordered-quantity contract. Matching, shortage review and the final receipt use the corrected number only. No request is sent and no stock moves while editing.
5. Locked or recovered receipts are never edited here and are unchanged.

Who may receive, the server functions, existing receipts and rollback (revert the screen change) are unchanged.

## Proof cases

- When `2e` is left in a quantity and `0.5` is typed, then review shows 0.5, and after confirming, the receipt, the order's received
  quantity and stock each rise by exactly 0.5. (Local browser and local database, invented product, for both forms.)
- When `2e` is left and Review or matching is pressed, then it is refused by product name and no request is sent, also when another
  line is complete.
- When the box started prefilled and when it started blank, then the result is the same.
- When the marked box gets `0`, then Receive Items skips the line and Quick Receive refuses it by name.

## Design challenge

One GPT-6.3 Astra (high) challenge, 2026-12-21, shared with the purchase order editor contract. Adopted: the zero and empty rules
above, which the first draft got wrong for Quick Receive, plus repeated entries, row removal and stock increases in the proof. Quick
Receive already locks its form while matching and rebuilds the review from each new match.

## Open business decisions

None.
