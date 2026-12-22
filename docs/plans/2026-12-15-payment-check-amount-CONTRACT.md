# Check Amount on Payments · #4042

Baseline staging aed9e2bdfe on 15 December 2026.

## Outcome and boundary

A negative Check Amount must never turn into a positive receipt. The field is a text input and currently calls parseDollarsToCents, which removes the sign (PaymentAllocation.tsx 426, 600, 712, 942 and parseCents.ts 31). The database already requires positive total cents (20270429001200_check_receipt_scope_and_binding.sql 290). The server cannot see the sign once removed. Correct the standalone Payments screen before parsing. Keep the shared parser, the separate invoice dialog (#3874), manual per-invoice amount parsing, other screens, permissions and server unchanged.

## Behavior

Keep the typed or pasted Check Amount visible. Accept ordinary unsigned dollars, cents, a leading dollar symbol and correctly grouped thousands. Reuse isWholeCentDollarInput and the existing dollar converter. Reject signs including Unicode minus, accounting parentheses, malformed or oversized values and excess precision. Show an inline correction without changing the entry. Use MONEY_PRECISION_MESSAGE for excess precision. Empty and zero retain their existing non-submittable behavior. An invalid amount cannot drive Auto-Allocate, Pay Full Balance, discount fills or Apply Payment. Manual per-invoice drafts keep working as before. They do not submit anything on their own. Preserve earlier allocations for correction. Clearing or undoing an allocation remains safe. No new save or reset path. Keep every existing valid payment confirmation, duplicate check, retry identity, date and allocation rule.

Trim outside spaces and at most one leading dollar sign and its following spaces. Strip commas only after validating their thousands positions. Reject everything outside that unsigned decimal format, including plus, minus, signed zero, trailing signs, Unicode dashes and parentheses. Never strip signs. For unsupported syntax or an unsafe whole-cent amount, show “Enter a positive check amount, such as $125.00.” Signs take priority over precision. For unsigned decimals beyond two places, always show MONEY_PRECISION_MESSAGE first, even on a very large entry. A fraction of a cent cannot be converted to test magnitude without rounding or truncating. Check the size once the entry represents whole cents. An empty or refused entry supplies zero only for display and button guards. A refusal is handled explicitly before any submission and the original text is retained.

No historical data inspection or correction. The original typed sign is not available in existing receipts. Other entry screens and per-invoice drafts need their own verification, including the cases tracked in #3874 and #4009. Verify the updated version after a fresh reload once deployed.

## Proof and scope

Use synthetic records on Payments. Test ASCII and Unicode minus, fullwidth minus, en dash, plus, trailing sign, signed zero, negatives after a dollar symbol, parentheses, previous valid allocation, correction, formatted positives, excessive precision, one cent and blank input. Confirm no request to allocate_payment from a refused entry. A corrected positive amount must retain exact cents. Exercise the screen locally with invented data. Keep tests for duplicates and retries. No live payment. Revert the UI and tests together if needed.

Files are src/pages/PaymentAllocation.tsx and src/pages/PaymentAllocation.test.tsx. Sol review is required. No new query, RPC, migration, data or access change.
