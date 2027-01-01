## 2027-01-01 - A short delivery stays short when the page reloads

A phone reloads a page it put aside. My Route's stop screen and the delivery page then filled every line back to the full planned amount without a word, so 40 of 45 could be saved and billed as 45 (Taha's phone review).

Both screens now keep the short amounts and the issue report on the phone, per person and delivery, and restore them after a reload with a message to check them. If the office changed a planned amount meanwhile, that line goes back to full and the message asks for the amount again. The kept copy is removed once the delivery is completed, and ignored after 7 days. If the phone cannot keep a copy, the driver is told to check the amounts just before completing. Two tabs open on the same delivery show the same amounts: a change in one reaches the other with a message. The signature, the signer's name and the proof choice are still entered again. Shared code: `src/hooks/useDeliveryEntryDraft.ts`, `src/lib/deliveryEntryDraft.ts`. No database change.

On Jobs, the header buttons wrap on a narrow screen, so New Job no longer sits off the right edge.
