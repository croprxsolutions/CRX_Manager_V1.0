## 2026-11-26 — What's New skips internal notes and shows links as plain text

- Release bot (`.github/scripts/release-flow.mjs` `usersSee()`): a PR's "What users see" lines that only say "None",
  "Nothing", "N/A" or "-" (a bare answer, an aside after it, or a listed tail such as "for users" or "yet"; e.g.
  "Nothing. Agent tooling only."; "None of the invoices need rounding now." stays) and the "🤖 Generated with …" footer no longer reach
  `src/releaseNotes.ts` and the What's New dialog; Markdown links show as their plain text. Checked against 400 real PR
  descriptions: only author "None/Nothing" answers drop (#2694, #2693, #2592, #2562, #2355, #2339). Applies from the next release; `src/releaseNotes.ts` is not edited by hand.
- Source: free-screens audit (2026-11-25), finding 5.
