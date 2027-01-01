// Written by the release bot (.github/scripts/release-flow.mjs) for each release. Don't edit by hand.
export interface ReleaseNotes {
  version: string;
  date: string;
  items: string[];
}

export const releaseNotes: ReleaseNotes = {
  "version": "0.6.0",
  "date": "2027-01-02",
  "items": [
    "Spray records show \"Being corrected\" while the office is fixing them, and Lot Trace finds every record in long results and follows its page switch.",
    "The new \"Mark as no-cost item\" button on a $0 product is on hold. Please don't mark any product, water included, until a later release says you can.",
    "Sales reps can change, review and file only their own blend tickets and the shared ones; admins can change any.",
    "Nothing changes. This fixes one unreliable test.",
    "The \"Skip to main content\" keyboard link no longer clears a form you are filling in.",
    "Nothing changes on the screens for admins, sales reps, office staff or drivers.",
    "You can remove a product's line from a saved quote and add new lines of the same product in one save.",
    "Phones reload a job before completing it when its crew or applicator changed, and people without the Dispatch Board page can no longer dispatch.",
    "nothing changes.",
    "Editing a delivery changes only what you changed, emptied fields really clear, and an out-of-date form is refused with a clear message.",
    "The Ground Crews window keeps text typed while a crew is being created or renamed. If the reply to adding a member is lost, trying again no longer adds the same person twice, and the window says what happened.",
    "Quick Receive no longer shows an error from an earlier match over the shipment you are entering.",
    "The Original applicator sheet now shows each product's total amount and unit for the job.",
    "Saving a change to a scheduled delivery no longer erases its tote numbers and line notes.",
    "Customer Documents now checks that an uploaded file is really stored, explains what to do if it is missing, and confirms an upload that finished after you left the customer.",
    "The blend recipe editor locks while it saves or loads, and tells you when a recipe or the list could not be loaded.",
    "When an admin switches the product on a line in **Edit PO**, the old product's cost is cleared, so the new product's cost must be entered before saving. Until then nothing saves, and the message names the line. Typing 0 still works for a free item.",
    "Picking the same product again keeps its cost. Quantity and other lines are untouched.",
    "Two paths already avoid the old cost and are unchanged: New PO starts a line at the chosen product's own cost, and the database sets the catalog cost when a sales rep switches a product.",
    "Mason's decision, December 22: `docs/manual/decision-log.d/2026-12-22-supplier-order-import-and-switched-cost.md`, which also records removing Import from PDF (#4222). Contract: `docs/plans/2026-12-21-po-editor-and-cost-correction-CONTRACT.md`. Screen only: no migration, permission or server change.",
    "Also removes the known-issues note that #4295 and #4298 finished.",
    "The Chemical Summary counts only finished jobs and names the ones it left out, and the Jobs list tells you when a downloaded Chemical Application Report was not marked Printed and lets you retry.",
    "Use New PO to enter a purchase order. Import from PDF is no longer available on the Purchase Orders page.",
    "On a purchase order's page:",
    "**Correct Unit Cost** saves nothing while any line's cost is empty or unfinished. Before, that line was skipped and the message still said \"Unit cost saved\". It now names the line and its saved cost, marks the box and keeps all typing. After a save it says how many lines the server saved.",
    "**Saving locks the form.** Edit PO, Correct Unit Cost and Cancel PO cannot be changed or closed while saving, and the page buttons unlock once the saved order shows. A second click on Submit can no longer report a false failure.",
    "**Edit PO** shows only the latest product search for the line being changed, and clears an unfinished unit cost on leaving the box so the corrected amount stands alone.",
    "**Cancel PO** forgets a typed reason when closed without cancelling.",
    "Moving to another order closes this order's dialogs.",
    "Fixes #4177, fixes #4178, fixes #4179, fixes #4182, fixes #4166, fixes #4206.",
    "Screen only: no migration, permission or server change. Contract: `docs/plans/2026-12-21-po-editor-and-cost-correction-CONTRACT.md`.",
    "If staff leave a half-typed quantity such as `2e` in **Receive Items** or **Quick Receive** and come back to type the right number, only the corrected number counts. Before, typing `5` after `2e` made `2e5`, which reads as 200,000.",
    "Leaving the box clears the unfinished text and marks the line. Review or matching is refused, naming the product, until a quantity is typed, so the line is never quietly skipped. After that each form keeps its own rule for zero: Receive Items skips the line, Quick Receive asks for a quantity or removal.",
    "Fixes #4180, fixes #4181.",
    "Screen only: no migration, permission or server change. Contract: `docs/plans/2026-12-21-receiving-quantity-reentry-CONTRACT.md`. It extends the ordered-quantity rule from #4184.",
    "Searching a list finds text stored with full-width characters (`ＡＢＣ-42`, common in pasted supplier documents) when staff type plain letters, and the other way round. On Purchase Orders, an older imported order can be found by its vendor reference in either form. The stored reference is unchanged, and only the same fields are searched.",
    "Fixes #4210.",
    "The fix is in the shared in-table search (`src/lib/tableSearchSort.ts`), so other lists using it gain the same match. Each character maps to one plain character, so nothing that matched before stops matching. `src/pages/PurchaseOrders.tsx` is untouched because #4222 changes it.",
    "No migration, no live data change.",
    "Product change history shows parent product names again.",
    "Quotes distinguish Presented, Maybe and Booked, hide cancelled history until requested, flag negative margins in red and offer optional manufacturer printing, while both builders remember your place and show manufacturer and Tier 2 pricing."
  ]
};
