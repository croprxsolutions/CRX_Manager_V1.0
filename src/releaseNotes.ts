// Written by the release bot (.github/scripts/release-flow.mjs) for each release. Don't edit by hand.
export interface ReleaseNotes {
  version: string;
  date: string;
  items: string[];
}

export const releaseNotes: ReleaseNotes = {
  "version": "0.3.0",
  "date": "2026-12-10",
  "items": [
    "Nothing. Release tooling only.",
    "On the Products page, the Inactive view now shows the date each product was turned off, so seasonal products can be found and turned back on together.",
    "The Getting Started guide and Crop Programs page now correctly explain where crop programs load and which booking levels hold stock.",
    "Nothing. Docs only.",
    "Typed a task and pressed Escape or clicked outside by mistake? The form now asks before throwing the text away.",
    "If the activity history can't load, the tab says so and offers Try again instead of claiming there is no activity.",
    "Post or delete a comment and the number on the card and the Comments tab updates straight away.",
    "If tags or team members can't load in Filters, the panel says so and offers Try again instead of looking empty.",
    "Clicking a payment, return or commission notice on the Notifications page now lands on that screen's list instead of a page that doesn't exist.",
    "If the Application Logbook can't load, you now also get an error message, not just a Try again box.",
    "During a slow save, the X in the corner is greyed out instead of looking like it should work.",
    "Nothing new on screen. Saving a field no longer quietly turns irrigation back off after another user turned it on.",
    "the invoice and product links in the Overdue Tasks alert now open the invoice or product.",
    "nothing changes on screen; screen-reader users hear what each control does.",
    "two new choices in the Activity Log filter, and no dead clicks on removed tasks.",
    "a clear \"could not be loaded\" message with Try again instead of an endless spinner after a dropped connection.",
    "If a Compliance tab can't load, it now shows Try again instead of spinning forever.",
    "after a save that picks up another user's owner change, the duplicate-name warning reflects the new owner.",
    "nothing. This is local proof tooling only.",
    "Team Board asks before throwing away a note you were typing.",
    "If another admin changed a product while you had it open, Product Detail now asks you to reload instead of silently undoing their change.",
    "None while the flags are off. Existing job create, edit and save are unchanged.",
    "What's New now lists only real changes, and links show as plain words."
  ]
};
