// Written by the release bot (.github/scripts/release-flow.mjs) for each release. Don't edit by hand.
export interface ReleaseNotes {
  version: string;
  date: string;
  items: string[];
}

export const releaseNotes: ReleaseNotes = {
  "version": "0.2.2",
  "date": "2026-12-03",
  "items": [
    "Month-End shows the month's figures in one card. Below it, the close checklist shows the items to review first, including a new \"Delivered, not billed yet\" list with a \"reviewed\" tick.",
    "on the application service page, a failed overrides load now shows a message on that card instead of sending the admin back to the list. Leaving with a half-typed override asks first. Billing fields are still hidden.",
    "If a farm's open invoices change while you are recording a check, Apply Payment now stops, says so, and asks you to allocate the check again instead of saving it against the old list.",
    "None (the new billing columns and fields are hidden until the field database is live).",
    "None (all new controls stay hidden until the field database is live)."
  ]
};
