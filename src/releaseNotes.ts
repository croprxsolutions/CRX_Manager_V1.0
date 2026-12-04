// Written by the release bot (.github/scripts/release-flow.mjs) for each release. Don't edit by hand.
export interface ReleaseNotes {
  version: string;
  date: string;
  items: string[];
}

export const releaseNotes: ReleaseNotes = {
  "version": "0.3.0",
  "date": "2026-12-04",
  "items": [
    "None while the flags are off. Existing job create, edit and save are unchanged.",
    "What's New now lists only real changes, and links show as plain words."
  ]
};
