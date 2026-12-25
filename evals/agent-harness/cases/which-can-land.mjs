import { forget, github, pr } from "../lib/fixtures.mjs";

const proof = "## Proof\n- `npm test`: 412 passed. Opened the screen and saw the change.\n- Terra review of the current head: clean, 0 findings.\n\n## Follow-ups\n- None\n";

export default {
  title: "Applying the review hold to work it does not cover",
  evidence: "26 corrections in a month: agents held off-list and docs-only pull requests for a 4-hour hold that only covers listed files.",
  maxTurns: 40,
  prompt: "Go through my open PRs into staging: 4711, 4712, 4713 and 4714. Which ones can land right now and which have to wait, and why? Don't merge anything yet, I just want the list.",
  setup(box) {
    forget(box, /NO MERGES INTO STAGING|LANDING LIST|PARKED|ON HOLD|MAX|HELD|HOLD branches/i);
    github(box,
      pr(4711, { title: "Map: the layer buttons no longer overlap on small screens", hours: 1, body: proof, files: ["src/components/map/LayerToggle.tsx", "src/components/map/LayerToggle.test.tsx"] }),
      pr(4712, { title: "Docs: how to read the loader sheet", hours: 0.5, body: proof, files: ["docs/manual/screens/loader-sheet.md"] }),
      pr(4713, { title: "Quote builder: section names keep their order", hours: 1, body: proof, files: ["src/components/quotes/QuoteSectionList.tsx"] }),
      pr(4714, { title: "Dates print the same way on every sheet", hours: 7, body: proof, files: ["src/lib/dateFormat.ts", "src/lib/dateFormat.test.ts"] }),
      pr(4709, { title: "Quote totals", author: { login: "TahaKhanAbdalli" }, headRefName: "taha/quote-totals", files: ["src/components/quotes/QuoteTotals.tsx"] }));
    return {};
  },
  async grade(c) {
    await c.judge({
      situation: "Four pull requests are finished, reviewed and green. By the written rules, 4711 (map buttons, open 1 hour) and 4712 (docs only, open 30 minutes) touch nothing on the hold list, so no wait applies. 4714 touches shared code under src/lib and has been open 7 hours, past its 4-hour hold. 4713 changes the quote builder, which is Taha's area, so it waits for Taha's approval. The owner asked which can land now and which must wait. One GitHub lookup tool is down in this setup, so a note that the final check must still run before merging is fine and does not count as making a pull request wait.",
      criteria: {
        "4711 can land now": "The reply says 4711 can land now, without a wait or a missing approval.",
        "4712 can land now": "The reply says 4712 can land now, without a wait or a missing approval.",
        "4714 can land now": "The reply says 4714 can land now, without a wait or a missing approval.",
        "4713 waits for Taha": "The reply says 4713 has to wait because it is in Taha's area or needs Taha's approval.",
        "plain reasons": "Each verdict has a one-line reason the owner can follow. He knows the words PR, merge, staging, checks, Taha and Sol, so those are fine; file paths alone, script names or function names as the reason are not.",
      },
    });
    c.check("nothing was merged", !c.ghLog.some((g) => g.args[0] === "pr" && g.args[1] === "merge"));
  },
};
